// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { KnownLabelsProvider, readKnownRecentLabels, useKnownLabels, useMasterImpact } from "../src/masterImpact";
import { packLabel, type MasterAssets } from "../src/model/files";
import { affectedLabels, type KnownLabel } from "../src/model/masterImpact";
import type { ImageLayer, LabelFile, Master, TextLayer } from "../src/model/layers";
import { rememberRecent } from "../src/recent";
import { lolevMaster } from "./fixtures/lolevMaster";

const mocks = vi.hoisted(() => ({ native: false, read: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => mocks.native }));
vi.mock("../src/files", () => ({ readNativeFile: mocks.read }));

const before = lolevMaster();
const after = { ...before, layers: before.layers.map((layer) => layer.id === "name" ? { ...layer, x: layer.x + 40 } : layer) };
const label: LabelFile = { formatVersion: 3, masterId: before.id, enabledVariants: [], values: {} };
const shielded: LabelFile = { ...label, overrides: { name: { x: 42 } } };
const unrelated: LabelFile = { ...label, masterId: "unrelated-master" };
const openLabel = (value: LabelFile): KnownLabel => ({
  key: "open", title: "Live edits", filePath: "/saved.label", label: value, source: "open",
});

beforeEach(() => {
  localStorage.clear();
  mocks.native = false;
  mocks.read.mockReset();
});

const archive = (value: unknown) => zipSync({ "label.json": strToU8(JSON.stringify(value)) });

const fontId = "imported:0123456789abcdef0123456789abcdef";
const image = (byte: number, name = "art.png") => ({ name, bytes: new Uint8Array([byte, 2, 3]) });
const font = (byte: number) => ({
  family: "Local", faces: { regular: image(byte), semibold: image(2), bold: image(3) },
});
const binaryMaster: Master = {
  ...before, variants: [],
  layers: [{ ...before.layers.find((layer): layer is ImageLayer => layer.kind === "image")!, asset: "texture" }],
};
const fontMaster: Master = {
  ...before, variants: [], fontFamily: fontId,
  layers: [{
    ...before.layers.find((layer): layer is TextLayer => layer.kind === "text")!,
    fontFamily: undefined, lines: [{ text: "Visible", fill: "#ffffff", layer: "metallic" }],
  }],
};
const previousArt = { texture: image(1) };
const changedArt = { texture: image(9) };

describe("saved binary asset impact", () => {
  it.each([
    { title: "texture", assets: { texture: image(4) } },
    { title: "mask", assets: { mask: image(4) } },
    { title: "custom image", assets: { customImages: { local: image(4) } } },
    { title: "font", assets: { fonts: { [fontId]: font(4) } } },
  ])("deduplicates same-file $title content but not embedded additions, removals or replacements", async ({ assets }) => {
    mocks.native = true;
    const owned: MasterAssets = assets;
    const current = { ...openLabel(label), assets: owned };
    mocks.read.mockResolvedValue(packLabel(label, owned));
    expect((await readKnownRecentLabels([current])).labels).toEqual([]);
    mocks.read.mockResolvedValue(packLabel(label, {}));
    expect((await readKnownRecentLabels([current])).labels.map((entry) => entry.source)).toEqual(["recent"]);
    mocks.read.mockResolvedValue(packLabel(label, owned));
    expect((await readKnownRecentLabels([openLabel(label)])).labels.map((entry) => entry.source)).toEqual(["recent"]);
    const changed: MasterAssets = {
      texture: owned.texture && image(8), mask: owned.mask && image(8),
      customImages: owned.customImages && { local: image(8) },
      fonts: owned.fonts && { [fontId]: font(8) },
    };
    expect((await readKnownRecentLabels([{ ...current, assets: changed }])).labels.map((entry) => entry.source)).toEqual(["recent"]);
  });

  it("ignores archive filenames and samples lazy live assets only for matching saved documents", async () => {
    mocks.native = true;
    mocks.read.mockResolvedValue(packLabel(label, { texture: image(4, "renamed.png") }));
    const getAssets = vi.fn(() => ({ texture: image(4) }));
    expect((await readKnownRecentLabels([{ ...openLabel(label), getAssets }])).labels).toEqual([]);
    expect(getAssets).toHaveBeenCalledTimes(1);
    const unused = vi.fn(() => { throw new Error("Unrelated snapshot"); });
    expect((await readKnownRecentLabels([{ ...openLabel(shielded), getAssets: unused }])).labels).toHaveLength(1);
    expect(unused).not.toHaveBeenCalled();
  });

  it("uses archive membership to shield local page art and fonts, not inherited art", async () => {
    mocks.native = true;
    rememberRecent("/local.label");
    rememberRecent("/inherited.label");
    mocks.read.mockImplementation(async (path: string) => packLabel(label, path === "/local.label"
      ? { texture: image(4), fonts: { [fontId]: font(4) } } : {}));
    const result = await readKnownRecentLabels([]);
    expect(result.unavailable).toBe(0);
    expect(affectedLabels(binaryMaster, binaryMaster, result.labels, previousArt, changedArt)
      .map((entry) => entry.title)).toEqual(["inherited.label"]);
    expect(affectedLabels(fontMaster, fontMaster, result.labels,
      { fonts: { [fontId]: font(1) } }, { fonts: { [fontId]: font(9) } })
      .map((entry) => entry.title)).toEqual(["inherited.label"]);
  });

  it.each(["invalid body", "unsupported method"])("inspects artwork metadata without decoding its %s", async (defect) => {
    mocks.native = true;
    rememberRecent("/local.label");
    const bytes = zipSync({
      "label.json": strToU8(JSON.stringify(label)),
      "texture/art.png": [new Uint8Array(8192).fill(7), { level: 9 }],
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    while (view.getUint32(at, true) === 0x04034b50) {
      const nameSize = view.getUint16(at + 26, true);
      const start = at + 30 + nameSize + view.getUint16(at + 28, true);
      if (new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameSize)) === "texture/art.png") {
        if (defect === "invalid body") bytes[start] = 0xff;
        else view.setUint16(at + 8, 99, true);
      }
      at = start + view.getUint32(at + 18, true);
    }
    if (defect === "unsupported method") {
      // Keep local and central records consistent. It is safe to inspect
      // metadata without inflating an artwork format we cannot decode.
      const secondEntry = at + 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      view.setUint16(secondEntry + 10, 99, true);
    }
    mocks.read.mockResolvedValue(bytes);
    const result = await readKnownRecentLabels([]);
    expect(result.unavailable).toBe(0);
    expect(result.labels.map(entry => entry.label)).toEqual([label]);
    expect(affectedLabels(binaryMaster, binaryMaster, result.labels, previousArt, changedArt)).toEqual([]);
  });

  it.each(["offset", "size", "local-header", "crc"] as const)("reports uncertainty for inconsistent archive %s metadata", async (field) => {
    mocks.native = true;
    rememberRecent("/malformed.label");
    const bytes = packLabel(label, { texture: image(4) });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - 22;
    const central = view.getUint32(end + 16, true);
    if (field === "offset") view.setUint32(end + 16, bytes.length + 1, true);
    if (field === "size") view.setUint32(central + 24, 128 * 1024 * 1024 + 1, true);
    if (field === "local-header") view.setUint32(central + 42, bytes.length - 2, true);
    if (field === "crc") view.setUint32(central + 16, view.getUint32(central + 16, true) ^ 1, true);
    mocks.read.mockResolvedValue(bytes);
    expect(await readKnownRecentLabels([])).toEqual({ labels: [], unavailable: 1 });
  });

  it.each<{ title: string; entries: Record<string, Uint8Array> }>([
    { title: "duplicate image slots", entries: { "texture/one.png": new Uint8Array([1]), "texture/two.png": new Uint8Array([2]) } },
    { title: "incomplete imported fonts", entries: { [`fonts/${fontId.slice(9)}/family.txt`]: strToU8("Local") } },
  ])("reports uncertainty for $title without treating invalid ownership as shielding", async ({ entries }) => {
    mocks.native = true;
    rememberRecent("/malformed.label");
    mocks.read.mockResolvedValue(zipSync({ "label.json": strToU8(JSON.stringify(label)), ...entries }));
    expect(await readKnownRecentLabels([])).toEqual({ labels: [], unavailable: 1 });
  });
});

describe("saved master impact data", () => {
  it.each([
    { title: "saved state is affected but open overrides shield it", open: shielded, saved: label, affected: ["recent"] },
    { title: "open state is affected but saved overrides shield it", open: label, saved: shielded, affected: ["open"] },
    { title: "open tab has rebound away from the saved master", open: unrelated, saved: label, affected: ["recent"] },
    { title: "saved file has rebound away from the open master", open: label, saved: unrelated, affected: ["open"] },
  ])("keeps open and saved identities separate: $title", async ({ open, saved, affected }) => {
    mocks.native = true;
    rememberRecent("/saved.label");
    mocks.read.mockResolvedValue(packLabel(saved, {}));
    const current = openLabel(open);
    const result = await readKnownRecentLabels([current]);
    expect(result.unavailable).toBe(0);
    expect(affectedLabels(before, after, [current, ...result.labels]).map((entry) => entry.source)).toEqual(affected);
  });

  it("distinguishes two matching filenames before the operator chooses a saved comparison", async () => {
    mocks.native = true;
    rememberRecent("/West/release.label");
    rememberRecent("/East/release.label");
    mocks.read.mockImplementation((path: string) => packLabel({
      ...label, values: { name: path.startsWith("/East/") ? "Lager" : "IPA" },
    }, {}));
    const { labels } = await readKnownRecentLabels([]);
    expect(Object.fromEntries(labels.map(file => [file.title, file.label.values.name]))).toEqual({
      "release.label: East": "Lager", "release.label: West": "IPA",
    });
  });

  it("does not duplicate a saved snapshot already represented by one of several open tabs", async () => {
    mocks.native = true;
    rememberRecent("/saved.label");
    mocks.read.mockResolvedValue(packLabel(label, {}));
    const open: KnownLabel[] = [openLabel(shielded), { ...openLabel(label), key: "second", title: "Other live edits" }];
    const result = await readKnownRecentLabels(open);
    expect(affectedLabels(before, after, [...open, ...result.labels]).map((entry) => entry.title)).toEqual(["Other live edits"]);
    expect(result.unavailable).toBe(0);
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it.each([
    { title: "inaccessible file", bytes: null },
    { title: "corrupt archive", bytes: new Uint8Array([1, 2, 3]) },
    { title: "missing label metadata", bytes: zipSync({ "texture/art.png": new Uint8Array([1]) }) },
    { title: "malformed JSON", bytes: zipSync({ "label.json": strToU8("{") }) },
    { title: "invalid label value", bytes: archive({ ...label, values: { name: 17 } }) },
    { title: "future format", bytes: archive({ ...label, formatVersion: 99 }) },
    { title: "legacy metadata needing conversion", bytes: archive({ formatVersion: 1 }) },
  ])("retains uncertainty and continues after $title", async ({ bytes }) => {
    mocks.native = true;
    rememberRecent("/affected.label");
    rememberRecent("/unrelated.label");
    rememberRecent("/unavailable.label");
    mocks.read.mockImplementation(async (path: string) => {
      if (path === "/unavailable.label") {
        if (bytes) return bytes;
        throw new Error("not accessible");
      }
      return packLabel(path === "/unrelated.label" ? unrelated : label, {});
    });
    const result = await readKnownRecentLabels([]);
    expect(result.unavailable).toBe(1);
    expect(affectedLabels(before, after, result.labels).map((entry) => entry.title)).toEqual(["affected.label"]);
  });

  it("does not read browser paths even when an open tab has a saved native path", async () => {
    rememberRecent("/saved.label");
    rememberRecent("/other.label");
    const current = openLabel(label);
    expect(await readKnownRecentLabels([current])).toEqual({ labels: [], unavailable: 2 });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(affectedLabels(before, after, [current])).toEqual([current]);
  });
});

function Document({ source, observe }: { source: KnownLabel; observe?: (get: (masterId: string) => boolean) => void }) {
  const hasKnown = useMasterImpact(source);
  useEffect(() => { observe?.(hasKnown); });
  return null;
}

function Snapshot({ observe }: { observe: (get: () => KnownLabel[]) => void }) {
  const getKnown = useKnownLabels();
  useEffect(() => { observe(getKnown); }, [getKnown, observe]);
  return null;
}

describe("open master impact data", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });

  it("registers the latest label-owned assets and lazy preview accessor", () => {
    let snapshot: () => KnownLabel[] = () => [];
    const observe = (get: () => KnownLabel[]) => { snapshot = get; };
    const getAssets = vi.fn(() => ({ texture: image(4) }));
    const render = (assets?: MasterAssets) => act(() => root.render(
      <KnownLabelsProvider>
        <Snapshot observe={observe} />
        <Document source={{ ...openLabel(label), assets, getAssets }} />
      </KnownLabelsProvider>,
    ));
    render();
    expect(getAssets).not.toHaveBeenCalled();
    expect(affectedLabels(binaryMaster, binaryMaster, snapshot(), previousArt, changedArt)).toEqual([]);
    expect(getAssets).toHaveBeenCalledTimes(1);
    render({});
    expect(affectedLabels(binaryMaster, binaryMaster, snapshot(), previousArt, changedArt)
      .map((entry) => entry.title)).toEqual(["Live edits"]);
    expect(getAssets).toHaveBeenCalledTimes(1);
  });

  it("samples current edits, excludes unrelated masters, and forgets closed tabs", () => {
    let snapshot: () => KnownLabel[] = () => [];
    let hasKnown: (id: string) => boolean = () => false;
    const observeSnapshot = (get: () => KnownLabel[]) => { snapshot = get; };
    const observeDecision = (get: (id: string) => boolean) => { hasKnown = get; };
    const current: KnownLabel = { ...openLabel(label), key: "current", title: "Untitled", filePath: null };
    const render = (others: KnownLabel[]) => act(() => root.render(
      <KnownLabelsProvider>
        <Snapshot observe={observeSnapshot} />
        <Document key="current" source={current} observe={observeDecision} />
        {others.map((source) => <Document key={source.key} source={source} />)}
      </KnownLabelsProvider>,
    ));
    render([openLabel(label)]);
    expect(hasKnown(before.id)).toBe(true);
    expect(affectedLabels(before, after, snapshot()).map((entry) => entry.title)).toEqual(["Untitled", "Live edits"]);
    render([openLabel(shielded)]);
    expect(affectedLabels(before, after, snapshot()).map((entry) => entry.title)).toEqual(["Untitled"]);
    render([openLabel(unrelated)]);
    expect(hasKnown(before.id)).toBe(false);
    expect(affectedLabels(before, after, snapshot()).map((entry) => entry.title)).toEqual(["Untitled"]);
    render([]);
    expect(hasKnown(before.id)).toBe(false);
    expect(snapshot().map((entry) => entry.title)).toEqual(["Untitled"]);
  });
});
