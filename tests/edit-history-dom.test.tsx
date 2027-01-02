// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { LoadedRaster } from "@/assets/io";
import { describeEdit } from "@/editHistory";
import { ArtworkOrigins } from "@/masterArtwork";
import { patchLayers, setContentIn, type Doc } from "@/model/edit";
import { starterMaster } from "@/model/starterLayers";
import { newLabel, useDocumentEdits } from "@/useDocumentEdits";
import { useDocumentArtwork } from "@/useDocumentArtwork";
import { useMasterSession } from "@/useMasterSession";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.restoreAllMocks());

it("describes grouped content and design changes with operator-facing layer names", () => {
  const master = starterMaster();
  const before: Doc = { master, label: newLabel(master) };
  const after = patchLayers(setContentIn(before, "name", "Juniper"), [["name", { x: 120, size: 18 }]]);
  expect(describeEdit(before, after)).toContain("Name: Content: Juniper, Position, Size");
  const changedMaster = { ...master, id: "other", name: "Seasonal" };
  expect(describeEdit(before, { master: changedMaster, label: newLabel(changedMaster) })).toBe("Switched master to Seasonal");
  expect(describeEdit(before, patchLayers(before, [["name", { enabled: false }]]))).toBe("Name: Disabled");
});

it("jumps across several master and file boundaries with renewed artwork, then branches safely", async () => {
  let url = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:history-${++url}`);
  const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const invalidated = vi.fn();
  let handle!: {
    edits: ReturnType<typeof useDocumentEdits>;
    session: ReturnType<typeof useMasterSession>;
    artwork: ReturnType<typeof useDocumentArtwork>;
  };
  function Probe() {
    const edits = useDocumentEdits(invalidated, "history-refusal");
    const session = useMasterSession(edits.docRef);
    const artwork = useDocumentArtwork({ active: true, edits, session, clearSelection: () => {} });
    handle = { edits, session, artwork };
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  const raster = (name: string, byte: number): LoadedRaster => ({
    name, bytes: new Uint8Array([byte]), srcBytes: new Uint8Array([byte]),
    previewBytes: new Uint8Array([byte]), previewUrl: `blob:${name}`, aspect: 1, kind: "png",
  });
  const switchTo = async (id: string, byte: number) => {
    const master = { ...starterMaster(), id, name: id };
    master.layers.push({ kind: "image", id: "logo", name: "Logo", enabled: true,
      x: 0, y: 0, anchor: "left", asset: "same", w: 10, style: { fill: "#000000", layer: "white" } });
    const next = { master, label: { ...newLabel(master), masterHint: `${id}.master` } };
    await act(async () => {
      handle.session.rememberSwitch(next, handle.artwork.savedAssetsRef.current);
      handle.session.resetMaster(master, {}, `/${id}.master`, undefined, byte);
      handle.session.origins.current = new ArtworkOrigins();
      const texture = handle.session.origins.current.template(raster(`${id}.png`, byte));
      const mask = handle.session.origins.current.template(raster(`${id}-mask.png`, byte));
      const logo = handle.session.origins.current.template({
        name: `${id}-logo.png`, previewUrl: `blob:${id}-logo`, aspect: 1,
        image: { kind: "png" as const, bytes: new Uint8Array([byte]) },
      });
      handle.artwork.installArtwork({ texture, mask, customImages: { same: logo } });
      handle.edits.setDoc(next, false);
    });
  };
  try {
    await switchTo("first", 1);
    await act(async () => handle.edits.setContent(handle.edits.doc.master.layers.find(l => l.id === "name")!, "First draft", "name-field"));
    const firstDraft = handle.edits.doc;
    await switchTo("second", 2);
    await switchTo("third", 3);
    await act(async () => handle.edits.setContent(handle.edits.doc.master.layers.find(l => l.id === "name")!, "Third draft", "name-field"));
    const latest = handle.edits.past.length;
    await act(async () => { handle.edits.setDirty(false); handle.edits.mutating(() => handle.artwork.jump(2))(); });
    expect(handle.edits.doc).toBe(firstDraft);
    expect(handle.edits.doc.label.values.name).toBe("First draft");
    expect(handle.session.masterFilePath.current?.target).toBe("/first.master");
    expect(handle.session.masterBaseline.at()).toBe(1);
    expect(handle.artwork.texture?.srcBytes[0]).toBe(1);
    expect(handle.artwork.mask?.srcBytes[0]).toBe(1);
    expect(handle.artwork.customImages.same.name).toBe("first-logo.png");
    expect(handle.artwork.customImages.same.image).toMatchObject({ kind: "png", bytes: new Uint8Array([1]) });
    expect(handle.artwork.labelAssets().customImages).toBeUndefined(); // inherited bytes stay with the master
    expect(handle.session.origins.current.local(handle.artwork.savedAssetsRef.current).texture).toBeNull();
    expect(handle.edits.dirty).toBe(true);
    expect(invalidated).toHaveBeenCalled();
    // The transient second-master URLs must be retired too, not only the
    // original third-master thumbnail when the jump started.
    expect(revoked.mock.calls.flat()).toContain("blob:history-1");
    await act(async () => handle.artwork.jump(latest));
    expect(handle.edits.doc.label.values.name).toBe("Third draft");
    expect(handle.session.masterFilePath.current?.target).toBe("/third.master");
    expect(handle.artwork.texture?.srcBytes[0]).toBe(3);
    expect(handle.artwork.mask?.srcBytes[0]).toBe(3);
    expect(handle.artwork.customImages.same.name).toBe("third-logo.png");
    expect(handle.artwork.customImages.same.image).toMatchObject({ kind: "png", bytes: new Uint8Array([3]) });
    await act(async () => handle.artwork.undo());
    expect(handle.edits.doc.label.values.name).toBeUndefined();
    await act(async () => handle.artwork.redo());
    expect(handle.edits.doc.label.values.name).toBe("Third draft");
    await act(async () => handle.artwork.jump(2));
    await act(async () => handle.edits.setContent(handle.edits.doc.master.layers.find(l => l.id === "name")!, "New branch", "name-field"));
    expect(handle.edits.canRedo).toBe(false);
    await act(async () => handle.artwork.undo());
    expect(handle.edits.doc).toBe(firstDraft);
    await act(async () => handle.edits.resetDoc({ master: starterMaster(), label: newLabel(starterMaster()) }));
    expect(handle.edits.past).toEqual([]);
    expect(handle.edits.future).toEqual([]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps each editor's cursor and edits independent", () => {
  const handles: ReturnType<typeof useDocumentEdits>[] = [];
  function Probe({ index }: { index: number }) {
    handles[index] = useDocumentEdits(() => {}, `editor-${index}`);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement("div", {}, createElement(Probe, { index: 0 }), createElement(Probe, { index: 1 }))));
  try {
    act(() => handles[0].editLabel(l => ({ ...l, masterHint: "first.master" }), false));
    act(() => handles[1].editLabel(l => ({ ...l, masterHint: "second.master" }), false));
    act(() => handles[0].jump(0));
    expect(handles[0].doc.label.masterHint).toBeUndefined();
    expect(handles[1].doc.label.masterHint).toBe("second.master");
    expect(handles[1].canRedo).toBe(false);
    act(() => handles[0].redo());
    expect(handles[0].doc.label.masterHint).toBe("first.master");
  } finally {
    act(() => root.unmount());
  }
});
