// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { KnownLabelsProvider, readKnownRecentLabels, useMasterImpact } from "../src/masterImpact";
import { MasterSaveReview } from "../src/components/MasterSaveReview";
import { packLabel } from "../src/model/files";
import { masterChanges } from "../src/model/edit";
import { rememberRecent } from "../src/recent";
import type { LabelFile } from "../src/model/layers";
import type { KnownLabel } from "../src/model/masterImpact";
import { lolevMaster } from "./fixtures/lolevMaster";

const mocks = vi.hoisted(() => ({ native: false, read: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => mocks.native }));
vi.mock("../src/files", () => ({ readNativeFile: mocks.read }));

const master = lolevMaster();
const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
const impactPanel = () => document.querySelector('section[aria-label="Affected existing labels"]')!;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  mocks.native = false;
  mocks.read.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function Entry({ title, value = label, path = null, saved = false, decide }: { title: string; value?: LabelFile; path?: string | null; saved?: boolean; decide?: (result: boolean) => void }) {
  const hasKnown = useMasterImpact({ title, label: value, filePath: path, saved });
  useEffect(() => { decide?.(hasKnown(master.id)); });
  return null;
}

describe("known master label sources", () => {
  it("never reads or asks for access to browser recent paths", async () => {
    rememberRecent("/private.label");
    expect(await readKnownRecentLabels([])).toEqual({ labels: [], unavailable: 1 });
    expect(mocks.read).not.toHaveBeenCalled();
    const decide = vi.fn();
    act(() => root.render(createElement(Entry, { title: "Untitled", decide })));
    expect(decide).toHaveBeenLastCalledWith(false);
  });

  it("recognizes registered browser saves without treating an unregistered editor as shared", () => {
    const decide = vi.fn();
    act(() => root.render(<Entry title="Saved.label" saved decide={decide} />));
    expect(decide).toHaveBeenLastCalledWith(false);
    act(() => root.render(
      <KnownLabelsProvider><Entry title="Saved.label" saved decide={decide} /></KnownLabelsProvider>,
    ));
    expect(decide).toHaveBeenLastCalledWith(true);
  });

  it("uses live tab edits and removes closed tabs from the review decision", () => {
    const decide = vi.fn();
    const render = (other?: LabelFile) => act(() => root.render(
      <KnownLabelsProvider>
        {other && <Entry title="Other" value={other} />}
        <Entry title="Current" decide={decide} />
      </KnownLabelsProvider>,
    ));
    render(label);
    expect(decide).toHaveBeenLastCalledWith(true);
    render({ ...label, masterId: "unrelated" });
    expect(decide).toHaveBeenLastCalledWith(false);
    render();
    expect(decide).toHaveBeenLastCalledWith(false);
  });

  it("uses only known native paths, reports inaccessible files, and parses saved states separately", async () => {
    mocks.native = true;
    rememberRecent("/missing.label");
    rememberRecent("/saved.label");
    mocks.read.mockImplementation(async (path: string) => {
      if (path === "/saved.label") return packLabel({ ...label, overrides: { name: { x: 50 } } }, {});
      throw new Error("not accessible");
    });
    const open: KnownLabel = { key: "open", title: "Current edits", label, filePath: "/saved.label", source: "open" };
    const result = await readKnownRecentLabels([open]);
    expect(mocks.read.mock.calls.map(([path]) => path)).toEqual(["/saved.label", "/missing.label"]);
    expect(result.unavailable).toBe(1);
    expect(result.labels[0].label.overrides).toEqual({ name: { x: 50 } });
    expect(result.labels[0].source).toBe("recent");
  });

  it("reports an unreadable recent label when its artwork headers disagree", async () => {
    mocks.native = true;
    rememberRecent("/art.label");
    const bytes = zipSync({
      "texture/art.png": new Uint8Array([1, 2, 3]),
      "label.json": strToU8(JSON.stringify(label)),
    }, { level: 0 });
    // Only the local header claims the artwork is compressed. Its directory
    // entry still says stored; the impact assessment cannot trust this ZIP.
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint16(8, 8, true);
    mocks.read.mockResolvedValue(bytes);
    expect(await readKnownRecentLabels([])).toEqual({ labels: [], unavailable: 1 });
  });

  it("deduplicates a saved file whose label state matches its open tab", async () => {
    mocks.native = true;
    rememberRecent("/saved.label");
    mocks.read.mockResolvedValue(packLabel(label, {}));
    const open: KnownLabel = { key: "open", title: "Saved.label", label, filePath: "/saved.label", source: "open" };
    expect(await readKnownRecentLabels([open])).toEqual({ labels: [], unavailable: 0 });
  });

  it("waits for native checks before allowing the master write", async () => {
    mocks.native = true;
    rememberRecent("/saved.label");
    let finish!: (bytes: Uint8Array) => void;
    mocks.read.mockReturnValue(new Promise<Uint8Array>((resolve) => { finish = resolve; }));
    const confirm = vi.fn();
    const changed = { ...master, physical: { ...master.physical, labelWidthIn: 99 } };
    await act(async () => root.render(
      <MasterSaveReview open changes={masterChanges(master, changed, label)}
        impact={{ before: master, master: changed, label }} onCancel={vi.fn()} onConfirm={confirm} />,
    ));
    const save = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Save Master")!;
    expect(save.disabled).toBe(true);
    await act(async () => { finish(packLabel(label, {})); });
    expect(save.disabled).toBe(false);
    expect(impactPanel().textContent).toContain("saved.label");
    act(() => save.click());
    expect(confirm).toHaveBeenCalledWith([], []);
  });

  it("keeps an invalid partial change in review until its dependent layer is included", async () => {
    const linked = lolevMaster();
    linked.layers = linked.layers.map((layer) => layer.id === "styleLine" ? { ...layer, y: { below: "name", gap: 4 } } : layer);
    const current = { ...label, overrides: { name: { enabled: false }, styleLine: { enabled: false } } };
    const changes = masterChanges(linked, linked, current);
    const confirm = vi.fn();
    await act(async () => root.render(
      <MasterSaveReview open changes={changes} impact={{ before: linked, master: linked, label: current }}
        onCancel={vi.fn()} onConfirm={confirm} />,
    ));
    const save = document.querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button:last-of-type')!;
    const include = (id: string) => act(() => {
      document.querySelector(`[data-row="promote-${id}-enabled"]`)!.closest("label")!.querySelector("input")!.click();
    });
    include("name");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not save master");
    expect(save.disabled).toBe(true);
    include("styleLine");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    act(() => save.click());
    expect(confirm).toHaveBeenCalledWith(changes, []);
  });

  it("refreshes impact from selected promotions without showing unrelated labels or contents", async () => {
    const current = { ...label, overrides: { name: { x: 345 } } };
    const changes = masterChanges(master, master, current);
    await act(async () => root.render(
      <KnownLabelsProvider>
        <Entry title="Existing.label" path="/existing.label" />
        <Entry title="Browser saved.label" saved />
        <Entry title="Unrelated secret" value={{ ...label, masterId: "another" }} path="/secret.label" />
        <Entry title="Untitled draft" />
        <MasterSaveReview open changes={changes} impact={{ before: master, master, label: current }} onCancel={vi.fn()} onConfirm={vi.fn()} />
      </KnownLabelsProvider>,
    ));
    const section = impactPanel();
    expect(section.textContent).not.toContain("Existing.label");
    await act(async () => {
      document.querySelector<HTMLElement>('[data-row="promote-name-x"]')!.closest("label")!.querySelector("input")!.click();
    });
    expect(section.textContent).toContain("Existing.label");
    expect(section.querySelector("ul")!.textContent).toContain("Browser saved.label");
    expect(section.querySelectorAll("ul")[1].textContent).not.toContain("Browser saved.label");
    expect(section.textContent).toContain("Untitled draft");
    expect(section.textContent).not.toContain("Unrelated secret");
    expect(section.textContent).not.toContain("345");
  });

  it("explains Save As without checking or listing existing files", async () => {
    mocks.native = true;
    rememberRecent("/saved.label");
    await act(async () => root.render(
      <KnownLabelsProvider>
        <Entry title="Existing.label" path="/existing.label" />
        <MasterSaveReview open as changes={[]} impact={{ before: master, master, label }} onCancel={vi.fn()} onConfirm={vi.fn()} />
      </KnownLabelsProvider>,
    ));
    expect(impactPanel().textContent).toContain("Existing labels keep the original");
    expect(impactPanel().textContent).not.toContain("Existing.label");
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
