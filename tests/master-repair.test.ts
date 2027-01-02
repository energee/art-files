// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import * as imageIo from "../src/assets/io";
import { readImportedFont } from "../src/fontImport";
import { beginMasterRepair, beginMasterRepairBytes, brokenRepairBindings, missingRepairImages, repairMasterBinding, repairMasterFont, repairMasterImage, validateMasterRepair } from "../src/masterRepair";
import { packMaster, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";

// Exercise actual PNG bytes in the headless decoder seam; native canvas decoding is integration-owned.
const rasterDecoder = vi.spyOn(imageIo, "readRaster").mockImplementation(async (file) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = PNG.sync.read(Buffer.from(bytes));
  return { name: file.name, srcBytes: bytes, bytes, previewBytes: bytes, kind: "png", aspect: png.width / png.height };
});
afterAll(() => rasterDecoder.mockRestore());
const raster = new PNG({ width: 1, height: 1 });
raster.data.fill(255);
const png = { name: "replacement.png", bytes: new Uint8Array(PNG.sync.write(raster)) };

const svg = { name: "replacement.svg", bytes: strToU8('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0H10V10H0Z"/></svg>') };
const raw = (json: unknown, entries: Record<string, Uint8Array> = {}) => zipSync({ "master.json": strToU8(JSON.stringify(json)), ...entries });

function brokenMaster() {
  const master = starterMaster();
  const text = master.layers.find((layer) => layer.kind === "text")!;
  text.binding = { to: "deleted", side: "bottom", gap: 8 };
  return { master, text };
}

describe("staged master repairs", () => {
  it("reopens the repaired archive with new image bytes and preserves unrelated JSON, layers and assets", async () => {
    const master = starterMaster();
    const image = master.layers.find((layer) => layer.kind === "image")!;
    image.asset = "missing-page-image";
    const original = { ...master, extensionData: { untouched: [1, "yes"] } };
    const unrelated = { name: "keep.svg", bytes: svg.bytes };
    let repair = await beginMasterRepairBytes(raw(original, { "custom/keep/keep.svg": unrelated.bytes }), "/broken.master");
    const originalJson = JSON.stringify(repair.json);
    repair = await repairMasterImage(repair, missingRepairImages(repair)[0], png);
    expect(JSON.stringify(original)).toBe(originalJson);
    expect(missingRepairImages(repair)).toEqual([]);
    const source = await validateMasterRepair(repair);
    const reopened = unpackMaster(packMaster(source.master, source.assets));
    expect(reopened.assets.texture).toEqual(png);
    expect(PNG.sync.read(Buffer.from(reopened.assets.texture!.bytes)).data).toEqual(raster.data);
    expect(reopened.assets.customImages?.keep).toEqual(unrelated);
    expect(reopened.master.layers).toEqual(master.layers);
    expect(reopened.master).toHaveProperty("extensionData", { untouched: [1, "yes"] });
    expect(reopened.master.id).toBe(master.id); // Only duplicateLibraryMaster mints the independent ID.
  });

  it("repairs a variant-only missing image without changing the base or healthy variants", async () => {
    const master = starterMaster();
    const template = master.layers.find((layer) => layer.kind === "image")!;
    master.variants.push({ id: "broken-art", name: "Broken art", layers: { extra: { ...template, id: "extra", role: "art", asset: "missing" } } });
    const repair = await beginMasterRepair(master, {}, "live");
    const staged = await repairMasterImage(repair, missingRepairImages(repair)[0], svg);
    const reopened = await validateMasterRepair(staged);
    const replacement = reopened.master.variants.find((variant) => variant.id === "broken-art")!.layers.extra;
    if (replacement.kind !== "image" || !replacement.asset) throw new Error("Expected a repaired variant image");
    expect(replacement.asset).toMatch(/^repair-/);
    expect(reopened.assets.customImages?.[replacement.asset]).toEqual(svg);
    expect(reopened.master.layers).toEqual(master.layers);
    expect(master.variants.find((variant) => variant.id === "broken-art")!.layers.extra).toMatchObject({ asset: "missing" });
  });

  it("refuses invalid embedded replacement images without changing the staged source", async () => {
    const master = starterMaster();
    master.layers.find((layer) => layer.kind === "image")!.asset = "missing";
    const repair = await beginMasterRepair(master, {}, "live");
    await expect(repairMasterImage(repair, missingRepairImages(repair)[0], { name: "bad.svg", bytes: strToU8("not an image") })).rejects.toThrow();
    expect(repair.assets).toEqual({});
    expect(repair.changes).toEqual([]);
    await expect(repairMasterImage(repair, missingRepairImages(repair)[0], svg)).rejects.toThrow(/replacement image/);
    await expect(repairMasterImage(repair, missingRepairImages(repair)[0], { ...png, name: "../replacement.png" })).rejects.toThrow(/replacement image/);
    await expect(repairMasterImage(repair, missingRepairImages(repair)[0], { ...svg, name: "spoofed.png" })).rejects.toThrow(/replacement image/);
    const staged = await repairMasterImage(repair, missingRepairImages(repair)[0], { ...png });
    staged.assets.texture!.bytes = strToU8("corrupted after staging");
    await expect(validateMasterRepair(staged)).rejects.toThrow();
  });

  it("converts a print-mask replacement to PNG before embedding it and rejects unsupported custom image types", async () => {
    const master = starterMaster();
    const template = master.layers.find((layer) => layer.kind === "image")!;
    master.layers.push({ ...template, id: "print-mask", role: "printMask", asset: "missing-mask" });
    const repair = await beginMasterRepair(master, {}, "live");
    const target = missingRepairImages(repair).find((layer) => layer.id === "print-mask" && !layer.variant)!;
    const converter = vi.spyOn(imageIo, "readPrintMask").mockImplementation(async (file) => {
      if (file.name.endsWith(".svg")) await imageIo.readCustomImage(file);
      else PNG.sync.read(Buffer.from(await file.arrayBuffer()));
      return { name: "replacement.png", image: { kind: "png", bytes: png.bytes }, aspect: 1 };
    });
    try {
      await expect(repairMasterImage(repair, target, { name: "unsupported.gif", bytes: png.bytes })).rejects.toThrow(/replacement image/);
      const staged = await repairMasterImage(repair, target, svg);
      expect(converter).toHaveBeenCalled();
      const reopened = await validateMasterRepair(staged);
      const layer = reopened.master.layers.find((value) => value.id === "print-mask")!;
      const embedded = reopened.assets.customImages?.[layer.kind === "image" ? layer.asset : ""];
      expect(embedded).toEqual(png);
      expect(PNG.sync.read(Buffer.from(embedded!.bytes)).data).toEqual(raster.data);
      expect(master.layers.find((value) => value.id === "print-mask")).toHaveProperty("asset", "missing-mask");
    } finally { converter.mockRestore(); }
  });

  it("retargets and explicitly detaches broken references while rejecting cycles and disabled targets", async () => {
    const { master, text } = brokenMaster();
    const other = master.layers.find((layer) => layer.kind === "text" && layer.id !== text.id)!;
    other.binding = { to: text.id, side: "bottom", gap: 1 };
    master.layers.push({ ...other, id: "disabled-target", enabled: false, binding: null, y: 20 });
    master.layers.push({ ...other, id: "safe-target", enabled: true, binding: null, y: 20 });
    let repair = await beginMasterRepairBytes(raw(master), "/invalid.master");
    const target = brokenRepairBindings(repair.json).find((layer) => layer.id === text.id && !layer.variant)!;
    await expect(repairMasterBinding(repair, target, other.id)).rejects.toThrow(/cyclic/);
    await expect(repairMasterBinding(repair, target, "disabled-target")).rejects.toThrow(/disabled/);
    const retargeted = await repairMasterBinding(repair, target, "safe-target");
    const retargetedFile = await validateMasterRepair(retargeted);
    expect(retargetedFile.master.layers.find((layer) => layer.id === text.id)?.binding?.to).toBe("safe-target");
    repair = await repairMasterBinding(repair, target, null);
    expect(brokenRepairBindings(repair.json)).toEqual([]);
    const reopened = await validateMasterRepair(repair);
    expect(reopened.master.layers.find((layer) => layer.id === text.id)?.binding).toBeNull();
    expect(master.layers.find((layer) => layer.id === text.id)?.binding?.to).toBe("deleted");
  });

  it("checks inherited base retargets against variant cycles before accepting a change", async () => {
    const { master, text } = brokenMaster();
    const other = master.layers.find((layer) => layer.kind === "text" && layer.id !== text.id)!;
    other.binding = null;
    master.variants.push({ id: "cycle", name: "Cycle", layers: { [other.id]: { binding: { to: text.id, side: "bottom", gap: 0 } } } });
    const repair = await beginMasterRepair(master, {}, "live");
    const target = brokenRepairBindings(repair.json).find((layer) => layer.id === text.id && !layer.variant)!;
    await expect(repairMasterBinding(repair, target, other.id)).rejects.toThrow(/cyclic/);
    expect(repair.changes).toEqual([]);
    const variantTarget = brokenRepairBindings(repair.json).find((layer) => layer.id === text.id && layer.variant === "cycle")!;
    const variantFixed = await repairMasterBinding(repair, variantTarget, null);
    const allFixed = await repairMasterBinding(variantFixed, target, other.id);
    const reopened = await validateMasterRepair(allFixed);
    expect(reopened.master.variants.find((variant) => variant.id === "cycle")!.layers[text.id].binding).toBeNull();
    expect(reopened.master.layers.find((layer) => layer.id === text.id)?.binding?.to).toBe(other.id);
  });

  it("replaces incomplete and unavailable fonts, including variant overrides, then reopens an imported replacement", async () => {
    const master = starterMaster();
    const previous = "imported:0123456789abcdef0123456789abcdef";
    master.fontFamily = previous;
    const text = master.layers.find((layer) => layer.kind === "text")!;
    master.variants.push({ id: "font", name: "Font", layers: { [text.id]: { fontFamily: previous } } });
    let repair = await beginMasterRepairBytes(raw(master, { "fonts/0123456789abcdef0123456789abcdef/family.txt": strToU8("Damaged") }), "/font.master");
    expect(repair.fontProblems).toContain(previous);
    const bytes = new Uint8Array(readFileSync("src/assets/fonts/Poppins-Regular.ttf"));
    const { id, font } = await readImportedFont([{ name: "Poppins-Regular.ttf", bytes }]);
    repair = await repairMasterFont(repair, previous, id, font);
    expect(repair.fontProblems).toEqual([]);
    const reopened = await validateMasterRepair(repair);
    expect(reopened.master.fontFamily).toBe(id);
    expect(reopened.master.variants.find((variant) => variant.id === "font")!.layers[text.id]).toMatchObject({ fontFamily: id });
    expect(reopened.assets.fonts?.[id].faces.regular.bytes).toEqual(bytes);
    expect(master.fontFamily).toBe(previous);
  });

  it("does not discard unsupported original archive data or save unresolved findings", async () => {
    const { master } = brokenMaster();
    const repair = await beginMasterRepairBytes(raw(master, { "unrecognized/user-data.bin": new Uint8Array([7]) }), "extra.master");
    const staged = await repairMasterBinding(repair, brokenRepairBindings(repair.json)[0], null);
    expect(staged.preservationErrors).toContain("unrecognized/user-data.bin");
    await expect(validateMasterRepair(staged)).rejects.toThrow(/cannot be discarded/);
    await expect(validateMasterRepair(await beginMasterRepair(master, {}, "live"))).rejects.toThrow();
  });
});
