import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readImportedFont } from "../src/fontImport";
import { pasteLayers } from "../src/model/clipboard";
import { addLabelLayer, applyPromotions, masterChanges, patchLayers, pinPromoted, setValue } from "../src/model/edit";
import { masterAssetIds, masterFontIds } from "../src/model/editLayers";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { LabelFile, Master } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";
import { lolevMaster } from "./fixtures/lolevMaster";

function fixture() {
  const master = lolevMaster();
  const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
  const first = addLabelLayer({ master, label }, "text");
  const second = addLabelLayer(first.doc, "image");
  const doc = patchLayers(second.doc, [[second.id, { asset: "pasted-art", x: 123 }]]);
  return { doc, privateId: first.id, promotedId: second.id };
}
function shown(master: Master, label: LabelFile) {
  return resolveLayers(master, label.enabledVariants, label.values, label.overrides).layers;
}

describe("explicit whole label layer promotion", () => {
  it("promotes pasted text with its imported font and reopens the carried font bytes", async () => {
    const { doc, privateId } = fixture();
    const { id: fontId, font } = await readImportedFont([{
      name: "SVN-Poppins-Bold.ttf",
      bytes: new Uint8Array(readFileSync("tests/fixtures/fonts/SVN-Poppins-Bold.ttf")),
    }]);
    const source = { ...doc.label.overrides![privateId], fontFamily: fontId } as Master["layers"][number];
    const pasted = pasteLayers(doc, {
      format: "label-lab/layers@1", layers: [source], boxes: {}, images: {}, fonts: { [fontId]: font },
    });
    const rows = masterChanges(doc.master, doc.master, pasted.doc.label).filter((r) => r.layerId === pasted.ids[0]);
    const result = applyPromotions(doc.master, pasted.doc.label, rows, undefined, new Set([fontId]));
    const reopened = unpackMaster(packMaster(result.master, { fonts: { [fontId]: font } }));
    expect(masterFontIds(reopened.master).has(fontId)).toBe(true);
    expect(reopened.assets.fonts?.[fontId]).toEqual(font);
    expect(reopened.master.layers.find((l) => l.id === pasted.ids[0])).toMatchObject({ fontFamily: fontId });
    expect(result.master.layers.some((l) => l.id === privateId)).toBe(false);
  });

  it("offers each addition once and never promotes unchecked additions", () => {
    const { doc, privateId, promotedId } = fixture();
    const rows = masterChanges(doc.master, doc.master, doc.label);
    expect(rows.map((r) => [r.source, r.layerId, r.path])).toEqual([
      ["layer", privateId, undefined], ["layer", promotedId, undefined],
    ]);
    expect(applyPromotions(doc.master, doc.label, []).master).toBe(doc.master);
    const selected = rows.filter((r) => r.layerId === promotedId);
    const result = applyPromotions(doc.master, doc.label, selected);
    expect(result.master.layers.some((l) => l.id === privateId)).toBe(false);
    expect(result.master.layers.at(-1)).toMatchObject({ id: promotedId, asset: "pasted-art", x: 123 });
    expect(shown(result.master, result.label)).toEqual(shown(doc.master, doc.label));
    expect(masterChanges(result.master, result.master, result.label).filter((r) => r.layerId === promotedId)).toEqual([]);
  });

  it.each([undefined, "collab"])("round-trips a partial promotion into %s with image bytes and private order", (target) => {
    const { doc, privateId, promotedId } = fixture();
    const rows = masterChanges(doc.master, doc.master, doc.label, target).filter((r) => r.layerId === promotedId);
    const result = applyPromotions(doc.master, doc.label, rows, target);
    const image = { name: "pasted.png", bytes: new Uint8Array([1, 2, 3]) };
    const savedMaster = unpackMaster(packMaster(result.master, { customImages: { "pasted-art": image } }));
    const savedLabel = unpackLabel(packLabel(result.label, {})).label!;
    expect(masterAssetIds(savedMaster.master).has("pasted-art")).toBe(true);
    expect(savedMaster.assets.customImages?.["pasted-art"]).toEqual(image);
    expect(shown(savedMaster.master, savedLabel)).toEqual(shown(doc.master, doc.label));
    expect(shown(doc.master, savedLabel)).toEqual(shown(doc.master, doc.label));
    expect(shown({ ...doc.master, id: "another-master" }, savedLabel).slice(-2).map((l) => l.id)).toEqual([privateId, promotedId]);
    if (target) {
      expect(savedMaster.master.layers.some((l) => l.id === promotedId)).toBe(false);
      expect(savedMaster.master.variants.find((v) => v.id === target)?.layers[promotedId]).toMatchObject({ asset: "pasted-art" });
    }
  });

  it("carries current filled content once, keeping local snapshots valid through later edits", () => {
    const { doc, privateId } = fixture();
    const filled = setValue(doc.label, privateId, "Birthday beer");
    const rows = masterChanges(doc.master, doc.master, filled).filter((r) => r.layerId === privateId);
    expect(rows).toHaveLength(1);
    const result = applyPromotions(doc.master, filled, rows);
    expect(result.master.layers.find((l) => l.id === privateId)).toMatchObject({ lines: [{ text: "Birthday beer" }] });
    expect(result.label.values[privateId]).toBeUndefined();
    const edited = patchLayers(result, [[privateId, { x: 77 }]]);
    const again = applyPromotions(edited.master, edited.label, masterChanges(edited.master, edited.master, edited.label).filter((r) => r.layerId === privateId));
    expect(unpackLabel(packLabel(again.label, {})).label?.overrides?.[privateId]).toMatchObject({ kind: "text", x: 77, lines: [{ text: "Birthday beer" }] });
  });

  it("keeps renames and all unchecked changes private", () => {
    const { doc, promotedId } = fixture();
    const renamed = patchLayers(doc, [["name", { name: "Private beer name" }], [promotedId, { name: "Private pasted art" }]]);
    expect(renamed.master).toBe(doc.master);
    const result = applyPromotions(renamed.master, renamed.label, []);
    expect(result.master.layers.find((l) => l.id === "name")?.name).toBe(doc.master.layers.find((l) => l.id === "name")?.name);
    expect(result.master.layers.some((l) => l.id === promotedId)).toBe(false);
    expect(shown(result.master, result.label).find((l) => l.id === promotedId)?.name).toBe("Private pasted art");
  });

  it("refuses stale review collisions with either base or an unselected variant", () => {
    const { doc, promotedId } = fixture();
    const rows = masterChanges(doc.master, doc.master, doc.label).filter((r) => r.layerId === promotedId);
    const layer = rows[0].to as Master["layers"][number];
    expect(() => applyPromotions({ ...doc.master, layers: [...doc.master.layers, layer] }, doc.label, rows)).toThrow(/already belongs/);
    const changed = { ...doc.master, variants: doc.master.variants.map((v) => ({ ...v, layers: { ...v.layers, [promotedId]: layer } })) };
    expect(() => applyPromotions(changed, doc.label, rows)).toThrow(/already belongs/);
  });

  it("preserves later edits and keeps deleted additions hidden during a write", () => {
    const { doc, promotedId } = fixture();
    const rows = masterChanges(doc.master, doc.master, doc.label).filter((r) => r.layerId === promotedId);
    const saved = applyPromotions(doc.master, doc.label, rows);
    const later = patchLayers(doc, [[promotedId, { x: 999 }]]).label;
    expect(shown(saved.master, pinPromoted(later, rows)).find((l) => l.id === promotedId)).toMatchObject({ x: 999 });
    const overrides = { ...doc.label.overrides };
    delete overrides[promotedId];
    const pinned = pinPromoted({ ...doc.label, overrides }, rows);
    expect(shown(saved.master, pinned).some((l) => l.id === promotedId)).toBe(false);
    expect(unpackLabel(packLabel(pinned, {})).label?.overrides?.[promotedId]).toMatchObject({ kind: "image", enabled: false });
  });
});
