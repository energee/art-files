// recovery-open-dom.test.tsx — a tab restored from a crash-recovery snapshot
// (#394) is still unsaved work: Save stays live, closing it prompts, and the
// snapshot moves to the new tab's key before the old one is dropped, so a
// second crash before a save can still offer it back. A restore Save can't
// rebind says so in a warning toast (the real <Toaster /> is mounted beside the
// editor).
// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import { lolevMaster } from "./fixtures/lolevMaster";
import { unsaved } from "../src/tabs";
import { mountToaster, settle, shown, toastTitles, unmountToaster } from "./real-timer-toaster";
import { memoryFileHandle } from "./memory-file-handle";
import { deferred } from "./deferred";
import { fileVersion, type FileVersion } from "../src/fileVersions";
import type { RecoverySnapshot, SnapshotArt } from "../src/recovery";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const calls = vi.hoisted(() => [] as string[]);
const kept = vi.hoisted(() => [] as {
  key: string; filePath?: string; fileModifiedAt?: number; fileVersion?: FileVersion;
}[]);
const savedVersion = vi.hoisted(() => ({ digest: "a".repeat(64), modifiedAt: 4 }));
const checks = vi.hoisted(() => ({
  version: { digest: "a".repeat(64), modifiedAt: 4 } as FileVersion | null,
  read: undefined as undefined | (() => Promise<FileVersion | null>),
}));
const snaps = vi.hoisted(() => [] as RecoverySnapshot[]);
const arts = vi.hoisted(() => [] as (SnapshotArt | undefined)[]);
const discards = vi.hoisted(() => ({ count: 0 }));
const copying = vi.hoisted(() => ({ succeeds: true }));
// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/recovery", async (importOriginal) => ({
  canRebind: (await importOriginal<typeof import("../src/recovery")>()).canRebind,
  keepRecovery: async (
    key: string, snap: RecoverySnapshot, art?: SnapshotArt,
  ) => {
    calls.push(`keep ${key}`);
    kept.push({ key, filePath: snap.filePath, fileModifiedAt: snap.fileModifiedAt, fileVersion: snap.fileVersion });
    snaps.push(snap);
    arts.push(art);
    return copying.succeeds;
  },
  dropRecovery: async (key: string) => { calls.push(`drop ${key}`); },
  discardCount: () => discards.count,
}));
vi.mock("../src/masterCache", () => ({
  cacheMaster: async () => {},
  cachedMaster: async () => null,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../src/files", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/files")>(),
  targetVersion: async () => checks.read ? checks.read() : checks.version,
}));
vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));

const { DocumentEditor } = await import("../src/App");

afterEach(() => {
  checks.version = savedVersion;
  checks.read = undefined;
  copying.succeeds = true;
});

type OpenRequest = ComponentProps<typeof DocumentEditor>["fileToOpen"];
async function restore(fileToOpen: OpenRequest,
  whileOpening?: (replace: (next: OpenRequest) => Promise<void>, container: HTMLElement) => Promise<void>) {
  const onMeta = vi.fn();
  const onOpenSettled = vi.fn();
  const props: ComponentProps<typeof DocumentEditor> = {
    active: true, fileToOpen, onOpenSettled, onMeta,
    saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(), recoveryKey: "now:2",
  };
  await mountToaster();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let expectedSeq = fileToOpen!.seq;
  const replace = (next: OpenRequest) => act(async () => {
    props.fileToOpen = next;
    expectedSeq = next!.seq;
    root.render(createElement(DocumentEditor, props));
  });
  /** Closes the tab: the editor unmounts, the toaster stays. */
  const closeTab = () => act(async () => { root.unmount(); });
  const unmount = async () => { await closeTab(); container.remove(); await unmountToaster(); };
  try {
    await act(async () => { root.render(createElement(DocumentEditor, props)); });
    if (whileOpening) await whileOpening(replace, container);
    await vi.waitFor(() => expect(onOpenSettled).toHaveBeenCalledWith(expectedSeq), { timeout: 4000 });
  } catch (err) {
    await unmount(); // the caller never gets the handle to do it
    throw err;
  }
  /** Re-arms the snapshot timer the way an edit does. */
  const rearm = (recoveryKey: string) => act(async () => { root.render(createElement(DocumentEditor, { ...props, recoveryKey })); });
  return { meta: () => onMeta.mock.calls.at(-1)![0], unmount, closeTab, container, rearm, saveSlot: props.saveSlot };
}

function snapshotFile(extra: Record<string, unknown> = {}, name = "alpha.label") {
  const bytes = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [],
    values: { name: [{ text: "Alpha", fill: "#F3CD80", layer: "metallic" }], ...extra },
  } as Parameters<typeof packLabel>[0], {});
  return new File([bytes as BlobPart], name);
}

it("a restored snapshot opens unsaved and takes the snapshot over", async () => {
  const { meta, unmount } = await restore({ seq: 1, file: snapshotFile(), recovered: "old:1" });
  try {
    expect(meta().title).toBe("Alpha");
    expect(unsaved(meta())).toBe(true);
    expect(meta().masterUnsaved).toBe(false); // no master rode along: the one on disk opens
    expect(meta().filePath).toBeNull();
    // Copied to this tab's key first, then the old key dropped.
    const keep = calls.indexOf("keep now:2");
    expect(keep).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("drop old:1")).toBeGreaterThan(keep);
    // The mount-time drop (nothing unsaved yet) is fine; none may follow the copy.
    expect(calls.slice(keep)).not.toContain("drop now:2");
  } finally {
    await unmount();
  }
}, 30_000);

it("a failed recovery takeover leaves the original snapshot available after another crash", async () => {
  copying.succeeds = false;
  calls.length = 0;
  const restored = await restore({ seq: 1, file: snapshotFile(), recovered: "old:failed-copy" });
  try {
    expect(restored.meta().dirty).toBe(true);
    expect(calls).toContain("keep now:2");
    expect(calls).not.toContain("drop old:failed-copy");
    expect(unpackLabel(snaps.at(-1)!.bytes).label?.values.name).toEqual([
      { text: "Alpha", fill: "#F3CD80", layer: "metallic" },
    ]);
  } finally {
    await restored.unmount();
  }
});

/** Add a Text layer through the Add layer menu: a label edit. */
async function addTextLayer(container: HTMLElement) {
  // base-ui's menu trigger opens on the full press, not click alone.
  const trigger = container.querySelector('[aria-label="Add layer"]')!;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    (trigger as HTMLElement).click();
    await Promise.resolve();
  });
  const text = Array.from(document.querySelectorAll('[role="menuitem"]'))
    .find((el) => el.textContent?.trim() === "Text") as HTMLElement;
  await act(async () => { text.click(); await Promise.resolve(); });
}
/** A master edit: select the Volume row, then Delete removes the layer. */
async function removeVolume(container: HTMLElement) {
  const row = container.querySelector('[data-layer-id="volume"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => { row.click(); });
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
  });
}
async function savedEdit(check: (snapshot: RecoverySnapshot) => void) {
  return vi.waitFor(() => {
    const snapshot = snaps.at(-1);
    if (!snapshot) throw new Error("No recovery copy written");
    check(snapshot);
    return snapshot;
  }, { timeout: 5000 });
}

const savedTextEdits = (count: number) => savedEdit(snapshot => {
  const overrides = unpackLabel(snapshot.bytes).label?.overrides ?? {};
  expect(Object.values(overrides).filter(layer => layer.kind === "text")).toHaveLength(count);
});

// #692: a master edit is what makes a tab unsaved, so its snapshot must hold
// the edit. It comes back as an edit: unsaved against the master as it was, so
// the tab still asks to save it, and a second crash can still offer it back.
it("a master edit survives a crash and stays an unsaved master edit", async () => {
  snaps.length = 0;
  const first = await restore({ seq: 1, file: snapshotFile(), recovered: "old:1" });
  let snap: (typeof snaps)[number];
  try {
    await removeVolume(first.container);
    expect(first.meta().masterUnsaved).toBe(true);
    snap = await savedEdit(snapshot => expect(snapshot.master).toBeDefined());
  } finally {
    await first.unmount();
  }
  expect(snap.master).toBeDefined();
  const edited = unpackMaster(snap.master!.edited).master;
  expect(edited.layers).toHaveLength(lolevMaster().layers.length - 1);

  snaps.length = 0;
  const { meta, unmount, container } = await restore({
    seq: 1, file: new File([snap.bytes as BlobPart], "alpha.label"), recovered: "old:1", recoveredMaster: snap.master,
  });
  try {
    expect(meta().masterUnsaved).toBe(true);
    expect(container.querySelector('[data-layer-id="volume"]')).toBeNull();
    expect(snaps[0].master).toEqual(snap.master); // moved to this tab's key with the snapshot
  } finally {
    await unmount();
  }
}, 60_000);

// The master in the snapshot is the whole of it: a file that has gone missing
// since must not stop the restore to ask for one.
it("a snapshot's master restores with no master file left to resolve", async () => {
  const base = { ...lolevMaster(), id: "gone" };
  const edited = { ...base, name: "Edited" };
  const bytes = packLabel({ formatVersion: 3, masterId: "gone", enabledVariants: [], values: {} }, {});
  const { meta, unmount } = await restore({
    seq: 1, file: new File([bytes as BlobPart], "alpha.label"), recovered: "old:1",
    recoveredMaster: { edited: packMaster(edited, {}), base: packMaster(base, {}) },
  });
  try {
    expect(meta().masterUnsaved).toBe(true);
  } finally {
    await unmount();
  }
}, 30_000);

// #717: edits leave the art alone, so a snapshot packs only the label and
// names art that compares equal; the whole .label is packed on request.
it("a snapshot after an edit carries no art and names the same art as the last", async () => {
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", async () => new FakeBitmap());
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  const blob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["png"])));
  const bytes = packLabel(
    { formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} },
    { texture: { name: "art.png", bytes: new Uint8Array(4096) } });
  const { container, unmount } = await restore({ seq: 1, file: new File([bytes as BlobPart], "alpha.label"), recovered: "old:1" });
  try {
    snaps.length = 0;
    arts.length = 0;
    await addTextLayer(container);
    const first = await savedTextEdits(1);
    const firstArt = arts.at(-1)!;
    await addTextLayer(container);
    const second = await savedTextEdits(2);
    const secondArt = arts.at(-1)!;
    for (const snapshot of [first, second]) expect(unpackLabel(snapshot.bytes).assets).toEqual({});
    expect(secondArt.ids).toHaveLength(firstArt.ids.length);
    firstArt.ids.forEach((id, i) => expect(secondArt.ids[i]).toBe(id));
    expect(unpackLabel(secondArt.pack()).assets.texture?.name).toBe("art.png");
  } finally {
    await unmount();
    context.mockRestore();
    blob.mockRestore();
    vi.unstubAllGlobals();
  }
}, 60_000);

it("an interrupted save leaves all artwork recoverable after a second crash and reopen", async () => {
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", async () => new FakeBitmap());
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  const blob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["png"])));
  const assets = {
    texture: { name: "texture.png", bytes: new Uint8Array([1, 2, 3]) },
    mask: { name: "white.png", bytes: new Uint8Array([4, 5, 6]) },
    customImages: { logo: { name: "logo.png", bytes: new Uint8Array([7, 8, 9]) } },
  };
  const original = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { logo: "logo" },
  }, assets);
  let interrupt!: () => void;
  const interrupted = new Promise<void>((resolve) => { interrupt = resolve; });
  const close = vi.fn(async () => {
    await interrupted;
    throw new DOMException("Save interrupted", "AbortError");
  });
  vi.stubGlobal("showSaveFilePicker", async () => memoryFileHandle("art.label", { close }));
  let saving: Promise<boolean> | undefined;
  const first = await restore({
    seq: 1, file: new File([original as BlobPart], "art.label"), recovered: "old:art",
  });
  try {
    await act(async () => { saving = first.saveSlot.current!(); });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    await removeVolume(first.container);
    snaps.length = 0;
    arts.length = 0;
    const snapshot = await savedEdit(snapshot => expect(snapshot.master).toBeDefined());
    expect(first.meta().masterUnsaved).toBe(true);
    expect(first.meta().dirty).toBe(true);
    const packed = arts.at(-1)!.pack();
    expect(unpackLabel(packed).assets).toEqual(assets);
    const crashed = new File([packed as BlobPart], snapshot.name);
    const recoveredMaster = snapshot.master;
    await first.unmount(); // a crash does not resolve the pending write
    interrupt();
    await expect(saving).resolves.toBe(false);

    let written: Uint8Array | undefined;
    vi.stubGlobal("showSaveFilePicker", async () => memoryFileHandle("reopened.label", { write: (bytes) => { written = bytes; } }));
    const second = await restore({ seq: 1, file: crashed, recovered: "old:again", recoveredMaster });
    try {
      expect(second.container.querySelector('[data-layer-id="volume"]')).toBeNull();
      expect(second.meta().masterUnsaved).toBe(true);
      await act(async () => { expect(await second.saveSlot.current!()).toBe(true); });
      expect(unpackLabel(written!).assets).toEqual(assets);
      expect(unpackLabel(written!).label).toEqual(unpackLabel(packed).label);
    } finally {
      await second.unmount();
    }
  } finally {
    interrupt();
    await saving;
    await first.unmount();
    context.mockRestore();
    blob.mockRestore();
    vi.unstubAllGlobals();
  }
}, 15_000);

it("moving the original artwork leaves its embedded bytes intact through recovery, Save and reopen", async () => {
  const folder = await mkdtemp(join(tmpdir(), "captiva-moved-art-"));
  const source = join(folder, "original.png");
  const moved = join(folder, "moved.png");
  const bytes = new Uint8Array([1, 9, 2, 8, 3]);
  await writeFile(source, bytes);
  const texture = { name: "original.png", bytes: new Uint8Array(await readFile(source)) };
  const archive = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [],
    values: { name: [{ text: "Moved art", fill: "#F3CD80", layer: "metallic" }] },
  }, { texture });
  await rename(source, moved);
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", async () => new FakeBitmap());
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  const blob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["png"])));
  let written: Uint8Array | undefined;
  vi.stubGlobal("showSaveFilePicker", async () => memoryFileHandle("moved-art.label", { write: data => { written = data; } }));
  try {
    const first = await restore({ seq: 1, file: new File([archive as BlobPart], "art.label"), recovered: "old:moved-art" });
    try {
      expect(first.meta().dirty).toBe(true);
      await act(async () => { expect(await first.saveSlot.current!()).toBe(true); });
      expect(unpackLabel(written!).assets.texture).toEqual(texture);
      expect(new Uint8Array(await readFile(moved))).toEqual(bytes);
    } finally {
      await first.unmount();
    }
    const second = await restore({ seq: 1, file: new File([written! as BlobPart], "moved-art.label") });
    try {
      expect(second.meta().dirty).toBe(false);
      await act(async () => { expect(await second.saveSlot.current!()).toBe(true); });
      expect(unpackLabel(written!).assets.texture).toEqual(texture);
    } finally {
      await second.unmount();
    }
  } finally {
    context.mockRestore();
    blob.mockRestore();
    vi.unstubAllGlobals();
    await rm(folder, { recursive: true, force: true });
  }
}, 15_000);

it("an unresolved file baseline never delays an edited document's recovery snapshot", async () => {
  const gate = deferred<File>();
  const file = snapshotFile();
  const memory = memoryFileHandle(file.name);
  // The editor only uses the handle's file and writable methods.
  const handle = { ...memory, getFile: vi.fn(() => gate.promise).mockResolvedValueOnce(file) } as unknown as FileSystemFileHandle;
  const restored = await restore({ seq: 1, handle });
  try {
    snaps.length = 0;
    await addTextLayer(restored.container);
    const snapshot = await savedTextEdits(1);
    expect(snapshot.fileVersion).toBeUndefined();
  } finally {
    gate.resolve(file);
    await restored.unmount();
  }
});

// UX audit 26: the shell hands back the file the tab was bound to when
// rebinding is safe, so Save writes there instead of asking where.
it("a restore the shell cleared to rebind saves back to the original file", async () => {
  const { meta, unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1", recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    expect(meta()).toMatchObject({ filePath: "/w/alpha.label", title: "alpha" });
    expect(unsaved(meta())).toBe(true);
  } finally {
    await unmount();
  }
}, 30_000);

// Audit: what the snapshots record decides the next launch's rebind. A
// rebound restore re-saves with the file and the baseline mtime it was cleared
// against, and the tab's later snapshots (bound, still edited) keep both.
it("a rebound restore's snapshots record the file and its baseline mtime", async () => {
  kept.length = 0;
  const { unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    expect(kept[0]).toEqual({ key: "now:2", filePath: "/w/alpha.label", fileModifiedAt: 4, fileVersion: savedVersion });
    await vi.waitFor(() => expect(kept.length).toBeGreaterThan(1), { timeout: 5000 });
    expect(kept.at(-1)).toEqual({ key: "now:2", filePath: "/w/alpha.label", fileModifiedAt: 4, fileVersion: savedVersion });
  } finally {
    await unmount();
  }
}, 30_000);

it("the immediate takeover preserves the saved baseline through a crash before the debounce", async () => {
  snaps.length = 0;
  const first = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  const immediate = snaps[0];
  await first.unmount();
  expect(immediate.fileVersion).toEqual(savedVersion);
  expect(await fileVersion(immediate.bytes, 4)).not.toEqual(savedVersion);
  const second = await restore({
    seq: 1, file: new File([immediate.bytes as BlobPart], immediate.name), recovered: "old:again",
    recoveredPath: { path: immediate.filePath!, rebind: true, version: immediate.fileVersion },
    recoveredMaster: immediate.master,
  });
  try {
    expect(second.meta().filePath).toBe("/w/alpha.label");
    expect(second.meta().dirty).toBe(true);
    expect(snaps.at(-1)!.fileVersion).toEqual(savedVersion);
  } finally {
    await second.unmount();
  }
});

it("a legacy reconnect approval without a digest cannot bind or gain a baseline", async () => {
  kept.length = 0;
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:legacy",
    recoveredPath: { path: "/w/alpha.label", rebind: true },
  });
  try {
    expect(restored.meta().filePath).toBeNull();
    expect(kept[0]).toMatchObject({ filePath: undefined, fileVersion: undefined });
  } finally {
    await restored.unmount();
  }
});

it("a same-time replacement after the shell check restores work without reconnecting", async () => {
  checks.version = { ...savedVersion, digest: "b".repeat(64) };
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    expect(restored.meta().filePath).toBeNull();
    expect(restored.meta().dirty).toBe(true);
    expect(snaps.at(-1)!.fileVersion).toBeUndefined();
  } finally {
    checks.version = savedVersion;
    await restored.unmount();
  }
});

it("an unreadable current file restores the snapshot without granting a save target", async () => {
  checks.read = async () => { throw new Error("Access unavailable"); };
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:unknown",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    expect(restored.meta()).toMatchObject({ filePath: null, dirty: true });
    expect(snaps.at(-1)!.fileVersion).toBeUndefined();
    expect(calls).toContain("drop old:unknown");
  } finally {
    await restored.unmount();
  }
});

it("a path claimed during the final recovery check is not rebound", async () => {
  const gate = deferred<FileVersion | null>();
  const read = vi.fn(() => gate.promise);
  checks.read = read;
  let available = true;
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:claim",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion, available: () => available },
  }, async () => {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    available = false;
    gate.resolve(savedVersion);
  });
  try {
    expect(restored.meta().filePath).toBeNull();
    expect(snaps.at(-1)!.filePath).toBeUndefined();
  } finally {
    checks.read = undefined;
    await restored.unmount();
  }
});

it("rechecks availability when committing the recovered binding", async () => {
  const available = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:claim",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion, available },
  });
  try {
    expect(restored.meta().filePath).toBeNull();
    expect(snaps.at(-1)!.filePath).toBeUndefined();
  } finally {
    await restored.unmount();
  }
});

it("a newer Open supersedes a recovery check without an old binding or snapshot takeover", async () => {
  const gate = deferred<FileVersion | null>();
  const read = vi.fn(() => gate.promise);
  checks.read = read;
  calls.length = 0;
  const restored = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:superseded",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  }, async (replace) => {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    await replace({
      seq: 2, file: snapshotFile({ name: [{ text: "Beta", fill: "#F3CD80", layer: "metallic" }] }, "beta.label"),
    });
    gate.resolve(savedVersion);
  });
  try {
    expect(restored.meta()).toMatchObject({ filePath: null, title: "beta", dirty: false });
    expect(calls).not.toContain("drop old:superseded");
    expect(calls).not.toContain("keep now:2");
    expect(toastTitles()).toEqual([]);
  } finally {
    checks.read = undefined;
    await restored.unmount();
  }
});

// Discard All leaves the tab mounted until the app goes, so a timer already
// armed must not write the discarded work back (#697). The quit can still be
// abandoned, so a timer armed afterwards snapshots as usual.
it("a snapshot timer armed before Discard All writes nothing, and a later one does", async () => {
  const { unmount, rearm } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await rearm("before-discard");
    kept.length = 0;
    discards.count += 1;
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(kept).toEqual([]);
    await rearm("after-discard");
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(kept.map((k) => k.key)).toEqual(["after-discard"]);
  } finally {
    vi.useRealTimers();
    await unmount();
  }
}, 30_000);

// A refused path must not ride along: with a fresh savedAt it could be
// rebound after a second crash.
it("a restore that cannot rebind re-saves its snapshot without the file", async () => {
  kept.length = 0;
  const { unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: false, version: savedVersion },
  });
  try {
    expect(kept[0]).toEqual({ key: "now:2", filePath: undefined, fileModifiedAt: undefined, fileVersion: undefined });
  } finally {
    await unmount();
  }
}, 30_000);

// The toast names the original by its base name, not the desktop path.
it("a restore that cannot rebind keeps Save asking where and names the original", async () => {
  const { meta, unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1", recoveredPath: { path: "/w/alpha.label", rebind: false },
  });
  try {
    expect(meta().filePath).toBeNull();
    await shown("Restored from alpha.label");
    expect(toastTitles()).toEqual(["Restored from alpha.label"]);
    expect(document.querySelector("[data-sonner-toast] [data-description]")!.textContent)
      .toBe("The saved file could not be verified as unchanged, or it is open in another tab, so Save asks where");
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("warning");
    expect(document.body.textContent).not.toContain("/w/");
    expect(document.body.textContent).not.toContain("Note:");
  } finally {
    await unmount();
  }
}, 30_000);

// The recovery note is its own toast beside the open's (a benched layer here).
it("the cannot-rebind note comes beside the open's other notes", async () => {
  const { unmount } = await restore({
    seq: 1, file: snapshotFile({ ghost: "Boo" }), recovered: "old:1",
    recoveredPath: { path: "/w/alpha.label", rebind: false },
  });
  try {
    await shown("Restored from alpha.label");
    await settle();
    expect(toastTitles()).toHaveLength(2);
    expect(toastTitles()).toEqual(expect.arrayContaining(["Restored from alpha.label", "Opened alpha.label with changes"]));
    expect(document.body.textContent).toMatch(/ghost/i);
  } finally {
    await unmount();
  }
}, 30_000);

// A restore note is about this tab's label; it does not outlive the tab.
it("closing the tab dismisses its cannot-rebind note", async () => {
  const { closeTab, unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1", recoveredPath: { path: "/w/alpha.label", rebind: false },
  });
  try {
    await shown("Restored from alpha.label");
    await closeTab();
    await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  } finally {
    await unmount();
  }
}, 30_000);

it("a restore that rebinds says nothing", async () => {
  const { unmount } = await restore({
    seq: 1, file: snapshotFile(), recovered: "old:1", recoveredPath: { path: "/w/alpha.label", rebind: true, version: savedVersion },
  });
  try {
    await settle();
    expect(toastTitles()).toEqual([]);
  } finally {
    await unmount();
  }
}, 30_000);
