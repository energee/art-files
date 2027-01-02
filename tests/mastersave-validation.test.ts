import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readImportedFont } from "../src/fontImport";
import type { ImportedFont } from "../src/labelfile";
import { applyPromotions, masterChanges } from "../src/model/edit";
import { packMaster, unpackMaster, type MasterAssets } from "../src/model/files";
import type { ImageLayer, LabelFile, Layer, Master } from "../src/model/layers";
import { assetChoices, masterAssetsForSave, masterSaveProblem, validateMasterSave } from "../src/model/masterPromotion";
import { lolevMaster } from "./fixtures/lolevMaster";

function fixture(asset = ""): { master: Master; label: LabelFile; image: ImageLayer } {
  const master = lolevMaster();
  const image = { ...master.layers.find((layer) => layer.id === "logo"), asset } as ImageLayer;
  master.layers = [image];
  master.variants = [];
  return { master, image, label: { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} } };
}
const file = { name: "logo.svg", bytes: new TextEncoder().encode("image bytes") };

describe("master save validation", () => {
  it.each([undefined, "collab"])("blocks a missing image value promoted into %s", async (target) => {
    const { master, label } = fixture();
    if (target) master.variants = [{ id: target, name: "Collab", layers: {} }];
    label.values.logo = "ghost";
    const rows = masterChanges(master, master, label, target).filter((row) => row.kind === "promote");
    const proposed = applyPromotions(master, label, rows, target).master;
    await expect(validateMasterSave(proposed, {}, { master, assets: {} })).rejects.toThrow(/Image ghost used by .*Logo has no file/);
  });

  it.each([undefined, "collab"])("blocks a whole added image layer with no bytes in %s", async (target) => {
    const { master, label, image } = fixture();
    if (target) master.variants = [{ id: target, name: "Collab", layers: {} }];
    label.overrides = { added: { ...image, id: "added", name: "Added logo", asset: "ghost" } };
    const rows = masterChanges(master, master, label, target).filter((row) => row.kind === "promote");
    const proposed = applyPromotions(master, label, rows, target).master;
    await expect(validateMasterSave(proposed, {}, { master, assets: {} })).rejects.toThrow("Image ghost used by");
  });

  it("does not let another layer borrow a legacy missing-image exemption", async () => {
    const { master, image } = fixture("ghost");
    const proposed = { ...master, layers: [...master.layers, { ...image, id: "another", name: "Another logo" }] };
    await expect(validateMasterSave(proposed, {}, { master, assets: {} })).rejects.toThrow("Image ghost used by Another logo");
    const choices = assetChoices(master, {}, { customImages: { ghost: file } }, proposed);
    expect(choices).toEqual([expect.objectContaining({ key: "custom:ghost", required: true })]);
    const saved = masterAssetsForSave(proposed, {}, choices).assets;
    await validateMasterSave(proposed, saved, { master, assets: {} });
    expect(unpackMaster(packMaster(proposed, saved)).assets.customImages?.ghost).toEqual(file);
  });

  it("allows unrelated edits to a legacy missing image but not a new file without a baseline", async () => {
    const { master } = fixture("ghost");
    const proposed = { ...master, name: "Renamed legacy master" };
    const result = masterAssetsForSave(proposed, {}, []);
    expect(result.missing).toBe(1);
    await validateMasterSave(proposed, result.assets, { master, assets: {} });
    expect(unpackMaster(packMaster(proposed, result.assets)).master.name).toBe("Renamed legacy master");
    await expect(validateMasterSave(proposed, result.assets)).rejects.toThrow("Image ghost used by");
    expect(assetChoices(master, {}, { customImages: { ghost: file } }, proposed)[0].required).toBe(false);
  });

  it("blocks removing a working variant override when it exposes a missing inherited image", async () => {
    const { master } = fixture("ghost");
    master.variants = [{ id: "collab", name: "Collab", layers: { logo: { asset: "working" } } }];
    const proposed = { ...master, variants: [{ ...master.variants[0], layers: {} }] };
    const assets = { customImages: { working: file } };
    await expect(validateMasterSave(proposed, assets, { master, assets })).rejects.toThrow("Image ghost used by Collab / Logo");
  });

  it("validates a structural-only proposal with no promotions", () => {
    const { master } = fixture();
    const proposed = { ...master, layers: master.layers.map((layer) => ({ ...layer, y: { below: "deleted", gap: 0 } })) };
    expect(masterSaveProblem(proposed, {}, { master, assets: {} })).toContain('bound to missing layer "deleted"');
  });

  it.each(["folder/logo.svg", "._logo.svg", ""])("blocks an image filename that reopening discards: %s", async (name) => {
    const { master } = fixture("logo");
    await expect(validateMasterSave(master, { customImages: { logo: { ...file, name } } })).rejects.toThrow("cannot be reopened");
  });

  it("leaves unselected private files out of validation and saved assets", async () => {
    const { master } = fixture();
    const privateAssets: MasterAssets = { texture: { name: "folder/private.png", bytes: file.bytes }, customImages: { private: file } };
    expect(assetChoices(master, {}, privateAssets, master)).toHaveLength(2);
    const result = masterAssetsForSave(master, {}, []);
    expect(result.assets.texture).toBeUndefined();
    expect(result.assets.customImages).toBeUndefined();
    await validateMasterSave(master, result.assets);
    expect(unpackMaster(packMaster(master, result.assets)).assets).toEqual({});
  });

  it.each([
    { role: "background" as const, id: "page-art", slot: "texture" as const },
    { role: "mask" as const, id: "page-ink", slot: "mask" as const },
    { role: undefined, id: "texture", slot: "texture" as const },
    { role: undefined, id: "mask", slot: "mask" as const },
  ])("uses the page well for $role / $id and refuses removing its bytes", async ({ role, id, slot }) => {
    const { master, image } = fixture(id);
    master.layers = [{ ...image, role }];
    master.variants = [{ id: "collab", name: "Collab", layers: { logo: { x: 12 } } }];
    const assets = { [slot]: file };
    await validateMasterSave(master, assets);
    const packed = masterAssetsForSave(master, assets, []);
    expect(packed.missing).toBe(0);
    expect(unpackMaster(packMaster(master, packed.assets)).assets[slot]).toEqual(file);
    const removed = masterAssetsForSave(master, assets, [{ key: `page:${slot}`, kind: slot, file: undefined, required: false }]);
    await expect(validateMasterSave(master, removed.assets, { master, assets })).rejects.toThrow(`Image ${id} used by Logo`);
  });

  it("requires consent for a newly referenced background file and checks variant-added page roles", async () => {
    const { master, image } = fixture();
    const proposed = { ...master, variants: [{
      id: "collab", name: "Collab", layers: { page: { ...image, id: "page", name: "Page", role: "background" as const, asset: "page-art" } },
    }] };
    const files = assetChoices(master, {}, { texture: file }, proposed);
    expect(files).toEqual([expect.objectContaining({ key: "page:texture", required: true })]);
    await expect(validateMasterSave(proposed, {}, { master, assets: {} })).rejects.toThrow("Image page-art used by Collab / Page");
    const assets = masterAssetsForSave(proposed, {}, files).assets;
    await validateMasterSave(proposed, assets, { master, assets: {} });
    expect(unpackMaster(packMaster(proposed, assets)).assets.texture).toEqual(file);
  });

  it("accepts a custom reserved-id fallback, but never substitutes it for a fixed page role", async () => {
    const { master, image } = fixture("texture");
    const assets = { customImages: { texture: file } };
    await validateMasterSave(master, assets);
    expect(masterAssetsForSave(master, assets, []).missing).toBe(0);
    master.layers = [{ ...image, role: "background" }];
    await expect(validateMasterSave(master, assets)).rejects.toThrow("Image texture used by Logo");
  });

  it("rejects invalid physical dimensions and an unknown master default font", () => {
    const { master } = fixture();
    expect(masterSaveProblem({ ...master, physical: { ...master.physical, labelWidthIn: -1 } }, {}))
      .toContain("physical.labelWidthIn");
    expect(masterSaveProblem({ ...master, fontFamily: "unavailable" as never }, {})).toContain("fontFamily");
  });

  it("blocks a missing imported font in the master or a variant", async () => {
    const { master } = fixture();
    const text = lolevMaster().layers.find((layer) => layer.id === "name")!;
    const id = "imported:0123456789abcdef0123456789abcdef";
    master.layers.push({ ...text, fontFamily: id } as Layer);
    await expect(validateMasterSave(master, {})).rejects.toThrow(`Font ${id} has no files`);
    master.layers = [text];
    master.variants = [{ id: "collab", name: "Collab", layers: { name: { fontFamily: id } } }];
    await expect(validateMasterSave(master, {})).rejects.toThrow(`Font ${id} has no files`);
  });

  it("rejects malformed, unparseable and mismatched imported font assets before a writer can proceed", async () => {
    const { master } = fixture();
    const fontFile = { name: "SVN-Poppins-Bold.ttf", bytes: new Uint8Array(readFileSync("tests/fixtures/fonts/SVN-Poppins-Bold.ttf")) };
    const { id, font } = await readImportedFont([fontFile]);
    master.layers.push({ ...lolevMaster().layers.find((layer) => layer.id === "name"), fontFamily: id } as Layer);
    const assets = { fonts: { [id]: font } };
    await validateMasterSave(master, assets);
    expect(unpackMaster(packMaster(master, assets)).assets.fonts?.[id]).toEqual(font);
    const incomplete = { ...font, faces: { regular: fontFile } } as ImportedFont;
    await expect(validateMasterSave(master, { fonts: { [id]: incomplete } })).rejects.toThrow("Import it again or choose another font");
    const broken = { ...font, faces: { regular: file, semibold: file, bold: file } };
    await expect(validateMasterSave(master, { fonts: { [id]: broken } })).rejects.toThrow("not a TTF or OTF font file");
    const forged = "imported:0123456789abcdef0123456789abcdef";
    master.layers = master.layers.map((layer) => layer.kind === "text" ? { ...layer, fontFamily: forged } : layer);
    await expect(validateMasterSave(master, { fonts: { [forged]: font } })).rejects.toThrow("is damaged");
  });
});
