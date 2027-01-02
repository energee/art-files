import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync, Zip, ZipPassThrough } from "fflate";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readImportedFont } from "../src/fontImport";
import { unpackArchive, type LabelAsset } from "../src/labelfile";
import { masterIndex, rememberMaster, resolveLabelMaster } from "../src/masters";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { ImageLayer, LabelFile } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";
import { starterMaster } from "../src/model/starterLayers";
import { buildPortableProject, readPortableProject, type PortableProjectInput } from "../src/portableProject";
import { PORTABLE_PROJECT_CAP, readPortableZip } from "../src/portableZip";

let desktop = true;
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop }));
// Only the native transport is substituted. The resolver reads the actual
// extracted sibling files and uses its normal hint, index and cache logic.
vi.mock("@/files", () => ({ readNativeFile: async (path: string) => new Uint8Array(await readFile(path)) }));
vi.mock("@/masterCache", () => {
  const cache = new Map<string, Uint8Array>();
  return {
    cacheMaster: async (id: string, bytes: Uint8Array) => { cache.set(id, bytes); },
    cachedMaster: async (id: string) => cache.get(id) ?? null,
    dropCachedMaster: async (id: string) => { cache.delete(id); },
  };
});

const svg = (name: string, width = 2): LabelAsset => ({ name, bytes: strToU8(`<svg viewBox="0 0 4 4"><rect width="${width}" height="3"/></svg>`) });
const raster = (name: string, value: number): LabelAsset => {
  const png = new PNG({ width: 2, height: 1 });
  png.data.fill(value);
  return { name, bytes: new Uint8Array(PNG.sync.write(png)) };
};
const image = (id: string, asset: string): ImageLayer => ({
  id, asset, name: id, kind: "image", enabled: true, x: 0, y: 0, anchor: "left", w: 20,
  style: { fill: "#FFFFFF", layer: "metallic" },
});
const labelFor = (masterId: string): LabelFile => ({ formatVersion: 3, masterId, enabledVariants: [], values: {} });
const input = (): PortableProjectInput => {
  const master = starterMaster();
  return { master, label: labelFor(master.id), masterAssets: {}, labelAssets: {} };
};
let folder: string | undefined;

beforeEach(() => {
  desktop = true;
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    const pixels = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
    return { width: pixels.width, height: pixels.height, close() {} };
  });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
    key: (index: number) => [...stored.keys()][index] ?? null,
    get length() { return stored.size; },
  });
});
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = undefined;
  vi.unstubAllGlobals();
});

describe("portable project ZIP", () => {
  it("opens the extracted label through the existing desktop resolver and keeps editable ownership intact", async () => {
    const source = input();
    source.master.name = "Unsaved template name";
    source.master.physical.labelWidthIn = 9;
    source.master.layers.push(image("badge", "badge"));
    source.master.variants.push({ id: "alternate", name: "Alternate", layers: { badge: { asset: "alternate-art", x: 12 } } });
    const background = source.master.layers.find(layer => layer.id === "background")!;
    if (background.kind === "image") background.asset = "texture";
    source.masterAssets = {
      texture: raster("C:\\Original\\private-folder\\default.png", 255),
      customImages: { badge: svg("/original/template/badge.svg"), "alternate-art": svg("alternate.svg", 3) },
    };
    source.label = {
      ...source.label, masterHint: "/Users/private/templates/original.master", enabledVariants: ["alternate"],
      values: { name: "Unsaved label content", badge: "private-art" },
      overrides: { badge: { w: 37 } }, dormant: { values: { oldLogo: "dormant-art", oldText: "not an image" }, variants: ["retired"] },
    };
    source.labelAssets = {
      texture: raster("/Users/private/art/private-texture.png", 128),
      customImages: {
        "private-art": svg("C:\\Users\\private\\filled-art.svg", 4),
        "dormant-art": svg("returning.svg", 1),
        "unrelated-secret": svg("must-not-leak.svg"),
      },
    };
    const before = structuredClone(source);
    const bytes = await buildPortableProject(source, "../My Project.zip");
    const entries = unzipSync(bytes);
    expect(Object.keys(entries).sort()).toEqual(["My-Project.label", "My-Project.master"]);
    const label = unpackLabel(entries["My-Project.label"]);
    const master = unpackMaster(entries["My-Project.master"]);
    expect(master.master).toEqual({ ...source.master, id: expect.stringMatching(/^master-[0-9a-f-]{36}$/) });
    expect(master.master.id).not.toBe(source.master.id);
    expect(label.label).toEqual({ ...source.label, masterId: master.master.id, masterHint: "./My-Project.master" });
    expect(master.assets.texture).toEqual({ name: "default.png", bytes: source.masterAssets.texture!.bytes });
    expect(master.assets.customImages).toEqual({
      badge: { name: "badge.svg", bytes: source.masterAssets.customImages!.badge.bytes },
      "alternate-art": source.masterAssets.customImages!["alternate-art"],
    });
    expect(label.assets.texture?.name).toBe("private-texture.png");
    expect(Object.keys(label.assets.customImages!).sort()).toEqual(["dormant-art", "private-art"]);
    expect(label.assets.customImages!["private-art"].name).toBe("filled-art.svg");
    for (const file of Object.values(entries)) {
      const inner = unpackArchive(file);
      expect(Object.keys(inner).join("\n")).not.toMatch(/Users|Original|private-folder|unrelated-secret/);
      const json = inner["label.json"] ?? inner["master.json"];
      expect(strFromU8(json)).not.toContain("/Users/");
    }
    expect(source).toEqual(before);
    expect(masterIndex()).toEqual({}); // Exporting is not a library/save operation.

    folder = await mkdtemp(join(tmpdir(), "portable-project-"));
    await Promise.all(Object.entries(entries).map(([name, data]) => writeFile(join(folder!, name), data)));
    const openedLabel = unpackLabel(new Uint8Array(await readFile(join(folder, "My-Project.label"))));
    const resolved = await resolveLabelMaster(openedLabel.label!.masterId, openedLabel.label!.masterHint, join(folder, "My-Project.label"));
    expect(resolved?.path).toBe(join(folder, "My-Project.master"));
    expect(resolved?.master).toEqual(master.master);
    expect(resolved?.assets).toEqual(master.assets);
    const layers = resolveLayers(resolved!.master, openedLabel.label!.enabledVariants, openedLabel.label!.values, openedLabel.label!.overrides).layers;
    expect(layers.find(layer => layer.id === "badge")).toMatchObject({ asset: "private-art", x: 12, w: 37 });
    expect(layers.find(layer => layer.id === "name")).toMatchObject({ lines: [{ text: "Unsaved label content" }] });

    const next = unpackLabel(unzipSync(await buildPortableProject(source, "copy"))["copy.label"]);
    expect(next.label?.masterId).not.toBe(label.label?.masterId);
  });

  it("opens in a browser after the included master is remembered, without source paths", async () => {
    desktop = false;
    const source = input();
    source.label.values.name = "Browser draft";
    const entries = unzipSync(await buildPortableProject(source, "browser"));
    const label = unpackLabel(entries["browser.label"]).label!;
    const master = unpackMaster(entries["browser.master"]);
    await rememberMaster(master.master, "browser.master", entries["browser.master"]);
    const resolved = await resolveLabelMaster(label.masterId, label.masterHint);
    expect(resolved).toEqual(master);
    expect(label.values.name).toBe("Browser draft");
    expect(masterIndex()[master.master.id].path).toBe("browser.master");
  });

  it.each([false, true])("keeps an explicit private replacement when its asset id matches (identical bytes: %s)", async identical => {
    const source = input();
    source.master.layers.push(image("logo", "shared-id"));
    source.masterAssets.customImages = { "shared-id": svg("template.svg", 2) };
    source.labelAssets.customImages = { "shared-id": identical
      ? { ...source.masterAssets.customImages["shared-id"], name: "private.svg" }
      : svg("private.svg", 4) };
    const entries = unzipSync(await buildPortableProject(source, "ownership"));
    expect(unpackMaster(entries["ownership.master"]).assets.customImages!["shared-id"]).toEqual(source.masterAssets.customImages["shared-id"]);
    expect(unpackLabel(entries["ownership.label"]).assets.customImages!["shared-id"]).toEqual(source.labelAssets.customImages["shared-id"]);
  });

  it("retains template and private imported fonts without duplicating the template family", async () => {
    const fontFile = (name: string) => ({ name: `/original/fonts/${name}`, bytes: new Uint8Array(readFileSync(new URL(`../src/assets/fonts/${name}`, import.meta.url))) });
    const base = await readImportedFont([fontFile("Poppins-Regular.ttf")]);
    const privateFont = await readImportedFont([fontFile("BarlowCondensed-Regular.ttf")]);
    const source = input();
    source.master.fontFamily = base.id;
    source.label.overrides = { name: { fontFamily: privateFont.id } };
    source.masterAssets.fonts = { [base.id]: base.font };
    source.labelAssets.fonts = { [base.id]: base.font, [privateFont.id]: privateFont.font };
    const entries = unzipSync(await buildPortableProject(source, "fonts"));
    const master = unpackMaster(entries["fonts.master"]);
    const label = unpackLabel(entries["fonts.label"]);
    expect(Object.keys(master.assets.fonts!)).toEqual([base.id]);
    expect(Object.keys(label.assets.fonts!)).toEqual([privateFont.id]);
    expect(master.assets.fonts![base.id].faces.regular.name).toBe("Poppins-Regular.ttf");
    expect(label.assets.fonts![privateFont.id].faces.regular.bytes).toEqual(privateFont.font.faces.regular.bytes);
  });

  it("decodes raster source bytes with the platform decoder and closes its scratch bitmap", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
      const pixels = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
      return { width: pixels.width, height: pixels.height, close };
    });
    const png = new PNG({ width: 2, height: 1 });
    png.data.fill(255);
    const source = input();
    source.labelAssets.texture = { name: "art.png", bytes: new Uint8Array(PNG.sync.write(png)) };
    const entries = unzipSync(await buildPortableProject(source, "raster"));
    expect(unpackLabel(entries["raster.label"]).assets.texture?.bytes).toEqual(source.labelAssets.texture.bytes);
    expect(close).toHaveBeenCalledOnce();
    source.labelAssets.texture = { name: "damaged.png", bytes: strToU8("not a PNG") };
    await expect(buildPortableProject(source, "invalid")).rejects.toThrow(/damaged.png cannot be reopened/);
  });

  it.each(["base", "off-variant", "private"])("rejects missing %s image dependencies instead of writing a lossy archive", async scope => {
    const source = input();
    if (scope === "base") source.master.layers.push(image("lost", "missing"));
    else if (scope === "off-variant") source.master.variants.push({ id: "off", name: "Off", layers: { lost: image("lost", "missing") } });
    else source.label.overrides = { lost: image("lost", "missing") };
    await expect(buildPortableProject(source, "missing")).rejects.toThrow(/missing.*has no file/);
  });

  it.each(["empty", "svg", "nested-id"])("rejects an invalid %s asset before producing any archive", async kind => {
    const source = input();
    const id = kind === "nested-id" ? "../hidden" : "private";
    source.label.overrides = { art: image("art", id) };
    source.labelAssets.customImages = { [id]: kind === "svg" ? { name: "broken.svg", bytes: strToU8("broken") }
      : kind === "empty" ? { name: "empty.svg", bytes: new Uint8Array() } : svg("nested.svg") };
    await expect(buildPortableProject(source, "invalid")).rejects.toThrow();
  });

  it("directly imports an editable isolated copy with complete art and fonts, without registering a library entry", async () => {
    const source = input();
    const font = await readImportedFont([{
      name: "Poppins-Regular.ttf",
      bytes: new Uint8Array(readFileSync(new URL("../src/assets/fonts/Poppins-Regular.ttf", import.meta.url))),
    }]);
    source.master.fontFamily = font.id;
    source.masterAssets.fonts = { [font.id]: font.font };
    source.master.layers.push(image("badge", "badge"));
    source.masterAssets.customImages = { badge: svg("badge.svg") };
    source.label.values.name = "Portable editable draft";
    source.labelAssets.texture = raster("private.png", 180);
    source.labelAssets.customImages = { badge: svg("private.svg", 4) };
    const bytes = await buildPortableProject(source, "direct");
    const original = unpackMaster(unzipSync(bytes)["direct.master"]).master;
    await rememberMaster(original, "/must-not-change/master.master", unzipSync(bytes)["direct.master"]);
    const indexBefore = masterIndex();
    const opened = await readPortableProject(bytes);
    expect(opened.master.id).not.toBe(original.id);
    expect(opened.master.id).not.toBe(source.master.id);
    expect(opened.label).toEqual({ ...source.label, masterId: opened.master.id, masterHint: undefined });
    expect(opened.masterAssets).toEqual(source.masterAssets);
    expect(opened.labelAssets).toEqual(source.labelAssets);
    expect(unpackMaster(opened.masterBytes)).toEqual({ master: opened.master, assets: opened.masterAssets });
    expect(masterIndex()).toEqual(indexBefore);
    const second = await readPortableProject(bytes);
    expect(second.master.id).not.toBe(opened.master.id);
  });

  it.each(["id", "hint", "label-json", "master-json", "legacy-label", "missing-image", "off-variant"])("rejects a malformed %s pair without changing the library", async kind => {
    const source = input();
    const files: Record<string, Uint8Array> = unzipSync(await buildPortableProject(source, "bad"));
    const master = unpackMaster(files["bad.master"]);
    const local = unpackLabel(files["bad.label"]);
    if (kind === "id") local.label!.masterId = "another";
    if (kind === "hint") local.label!.masterHint = "/library/existing.master";
    if (kind === "missing-image") local.label!.overrides = { lost: image("lost", "missing") };
    if (kind === "off-variant") master.master.variants.push({ id: "off", name: "Off", layers: { lost: image("lost", "missing") } });
    files["bad.master"] = kind === "master-json" ? zipSync({ "master.json": strToU8("{") }) : packMaster(master.master, master.assets);
    files["bad.label"] = kind === "label-json" ? zipSync({ "label.json": strToU8("{") })
      : kind === "legacy-label" ? zipSync({ "config.json": strToU8("{}") }) : packLabel(local.label!, local.assets);
    await expect(readPortableProject(zipSync(files))).rejects.toThrow();
    expect(masterIndex()).toEqual({});
  });

  it.each(["../escape.label", "/escape.label", "C:\\escape.label", "nested/escape.label", "escape\u0000.label"])("rejects unsafe outer paths: %s", async path => {
    const files = unzipSync(await buildPortableProject(input(), "safe"));
    await expect(readPortableProject(zipSync({ [path]: files["safe.label"], "safe.master": files["safe.master"] }))).rejects.toThrow(/malformed or unsafe/);
    expect(masterIndex()).toEqual({});
  });

  it.each(["../secret", "custom/../secret.svg", "custom/a/../../secret.svg", "custom/__proto__/secret.svg", "texture\\evil.png"])("rejects unsafe nested paths: %s", async path => {
    const files = unzipSync(await buildPortableProject(input(), "safe"));
    files["safe.master"] = zipSync({ ...unzipSync(files["safe.master"]), [path]: strToU8("secret") });
    await expect(readPortableProject(zipSync(files))).rejects.toThrow(/malformed or unsafe/);
  });

  it("rejects duplicate records, links, corrupt bytes, mismatched local records, extra files and truncated directories", async () => {
    const files = unzipSync(await buildPortableProject(input(), "safe"));
    const duplicate = new Zip();
    const chunks: Uint8Array[] = [];
    duplicate.ondata = (error, chunk) => { if (error) throw error; chunks.push(chunk); };
    for (let i = 0; i < 2; i++) {
      const entry = new ZipPassThrough("master.json");
      duplicate.add(entry);
      entry.push(unzipSync(files["safe.master"])["master.json"], true);
    }
    duplicate.end();
    files["safe.master"] = new Uint8Array(Buffer.concat(chunks));
    await expect(readPortableProject(zipSync(files))).rejects.toThrow(/malformed or unsafe/);

    const valid = await buildPortableProject(input(), "safe");
    const directory = (bytes: Uint8Array) => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return view.getUint32(bytes.length - 6, true);
    };
    const link = valid.slice();
    new DataView(link.buffer).setUint32(directory(link) + 38, 0xa000 << 16, true);
    await expect(readPortableProject(link)).rejects.toThrow(/malformed or unsafe/);
    const corrupt = valid.slice();
    corrupt[50] ^= 1;
    await expect(readPortableProject(corrupt)).rejects.toThrow();
    const mismatch = valid.slice();
    mismatch[30] = "X".charCodeAt(0);
    await expect(readPortableProject(mismatch)).rejects.toThrow(/malformed or unsafe/);
    await expect(readPortableProject(valid.subarray(0, valid.length - 10))).rejects.toThrow();
    await expect(readPortableProject(zipSync({ ...unzipSync(valid), "unexpected.txt": strToU8("no") }))).rejects.toThrow(/malformed or unsafe/);
  });

  it("refuses declared oversized nested files before inflating or decoding them", async () => {
    const files = unzipSync(await buildPortableProject(input(), "large"));
    const nested = files["large.master"].slice();
    const view = new DataView(nested.buffer);
    const directory = view.getUint32(nested.length - 6, true);
    view.setUint32(directory + 24, 128 * 1024 * 1024 + 1, true);
    view.setUint32(22, 128 * 1024 * 1024 + 1, true);
    files["large.master"] = nested;
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    await expect(readPortableProject(zipSync(files))).rejects.toThrow(/256 MiB project limit/);
    expect(decode).not.toHaveBeenCalled();
  });

  it("bounds actual inflation even when a nested directory lies about its uncompressed size", async () => {
    const files = unzipSync(await buildPortableProject(input(), "lying"));
    const nested = files["lying.master"].slice();
    const view = new DataView(nested.buffer);
    const directory = view.getUint32(nested.length - 6, true);
    view.setUint32(directory + 24, 8, true);
    view.setUint32(22, 8, true);
    files["lying.master"] = nested;
    await expect(readPortableProject(zipSync(files))).rejects.toThrow(/project limit/);
    const healthy = unzipSync(await buildPortableProject(input(), "budget"));
    expect(() => readPortableZip(healthy["budget.master"], "master", { used: PORTABLE_PROJECT_CAP })).toThrow(/project limit/);
  });

  it("refuses missing and damaged imported font bytes", async () => {
    const source = input();
    const id = "imported:0123456789abcdef0123456789abcdef";
    source.label.overrides = { name: { fontFamily: id } };
    await expect(buildPortableProject(source, "missing-font")).rejects.toThrow(/Font.*has no files/);
    const bad = { name: "bad.ttf", bytes: strToU8("not a font") };
    source.labelAssets.fonts = { [id]: { family: "Bad", faces: { regular: bad, semibold: bad, bold: bad } } };
    await expect(buildPortableProject(source, "invalid-font")).rejects.toThrow(/Font.*invalid/);
  });
});
