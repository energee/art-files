import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readImportedFont } from "../src/fontImport";
import { duplicateMasterHealthIds, inspectMasterHealth, inspectMasterHealthBytes } from "../src/masterHealth";
import { packMaster, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";

function raw(master: unknown, assets: Record<string, Uint8Array> = {}) {
  return zipSync({ "master.json": strToU8(JSON.stringify(master)), ...assets });
}
function image() { return starterMaster().layers.find((layer) => layer.kind === "image")!; }

describe("read-only master health", () => {
  it("does not warn about legitimate empty image fields or bundled fonts", async () => {
    const master = starterMaster();
    master.variants.push({ id: "optional", name: "Optional", layers: { slot: { ...image(), id: "slot", role: "art", asset: "" } } });
    const bytes = packMaster(master, {});
    const before = bytes.slice();
    const report = await inspectMasterHealthBytes(bytes, "/starter.master");
    expect(report.findings).toEqual([]);
    expect(report.checked).toEqual(["data", "artwork", "fonts"]);
    expect(bytes).toEqual(before);
    expect(unpackMaster(bytes).master).toEqual(master);
  });

  it("names missing base, variant and disabled artwork, but accepts available role and referenced assets", async () => {
    const master = starterMaster();
    master.layers.push({ ...image(), id: "bad", name: "Crest", role: "art", asset: "lost-base", enabled: false });
    master.layers[0] = { ...image(), asset: "texture" };
    master.variants.push({ id: "collab", name: "Collaboration", layers: {
      bad: { asset: "lost-variant" },
      present: { ...image(), id: "present", role: "art", asset: "present-art" },
      empty: { ...image(), id: "empty", role: "art", asset: "" },
    } });
    const report = await inspectMasterHealthBytes(raw(master, {
      "texture/bg.png": new Uint8Array([1]), "custom/present-art/crest.png": new Uint8Array([2]),
    }), "art.master");
    expect(report.findings.map((finding) => finding.detail)).toEqual([
      expect.stringContaining("Crest: missing artwork lost-base"),
      expect.stringContaining("Variant Collaboration, layer Crest: missing artwork lost-variant"),
    ]);
    expect(report.findings.every((finding) => finding.category === "artwork")).toBe(true);
  });

  it("checks data and fonts independently even when Open refuses a file", async () => {
    const master = starterMaster();
    master.fontFamily = "imported:missing-default";
    const text = master.layers.find((layer) => layer.kind === "text")!;
    text.binding = { to: "deleted-target", side: "bottom", gap: 0 };
    master.variants.push({ id: "night", name: "Night", layers: { [text.id]: { fontFamily: "imported:missing-variant" } } });
    const bytes = raw(master);
    expect(() => unpackMaster(bytes)).toThrow();
    const report = await inspectMasterHealthBytes(bytes, "invalid.master");
    expect(report.id).toBe(master.id);
    expect(report.findings).toContainEqual({ category: "data", detail: expect.stringContaining('missing layer "deleted-target"') });
    expect(report.findings).toContainEqual({ category: "fonts", detail: expect.stringContaining("Master default: font imported:missing-default") });
    expect(report.findings).toContainEqual({ category: "fonts", detail: expect.stringContaining("Variant Night") });
  });

  it("reports cyclic bindings introduced by variants with the original diagnostic", async () => {
    const master = starterMaster();
    const [first, second] = master.layers.filter((layer) => layer.kind === "text");
    master.variants.push({ id: "cycle", name: "Cycle", layers: {
      [first.id]: { binding: { to: second.id, side: "bottom", gap: 0 } },
      [second.id]: { binding: { to: first.id, side: "bottom", gap: 0 } },
    } });
    const report = await inspectMasterHealthBytes(raw(master), "cycle.master");
    expect(report.findings).toEqual([{ category: "data", detail: expect.stringMatching(/variant "cycle".*cyclic binding/) }]);
  });

  it("handles invalid JSON, missing metadata and unsupported data without a healthy verdict", async () => {
    const malformed = await inspectMasterHealthBytes(zipSync({ "master.json": strToU8("{broken") }), "broken.master");
    expect(malformed.checked).toEqual([]);
    expect(malformed.findings[0].category).toBe("data");
    expect(malformed.findings[0].detail).toMatch(/JSON|position|property/i);
    const missing = await inspectMasterHealthBytes(zipSync({ "other.txt": strToU8("hello") }), "other.master");
    expect(missing.findings[0].category).toBe("data");
    expect(missing.findings[0].detail).toMatch(/no master document.*\.master/);
    const future = await inspectMasterHealthBytes(raw({ ...starterMaster(), formatVersion: 999 }), "future.master");
    expect(future.findings[0].category).toBe("data");
    expect(future.findings[0].detail).toMatch(/newer|999/);
  });

  it("keeps artwork checks useful when the font container is incomplete", async () => {
    const master = starterMaster();
    master.layers[0] = { ...image(), asset: "missing-background" };
    const report = await inspectMasterHealthBytes(raw(master, { "fonts/0123456789abcdef0123456789abcdef/family.txt": strToU8("Lost font") }), "partial.master");
    expect(report.checked).not.toContain("fonts");
    expect(report.findings).toContainEqual({ category: "fonts", detail: expect.stringMatching(/font/i) });
    expect(report.findings).toContainEqual({ category: "artwork", detail: expect.stringContaining("missing-background") });
  });

  it("validates embedded font bytes without registering them, and detects damaged content IDs", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("../src/assets/fonts/Poppins-Regular.ttf", import.meta.url)));
    const { font, id } = await readImportedFont([{ name: "Poppins.ttf", bytes }]);
    const master = { ...starterMaster(), fontFamily: id };
    expect((await inspectMasterHealth(master, { fonts: { [id]: font } }, "valid.master")).findings).toEqual([]);
    const otherId = "imported:00000000000000000000000000000000";
    const damaged = await inspectMasterHealth({ ...master, fontFamily: otherId }, { fonts: { [otherId]: font } }, "damaged.master");
    expect(damaged.findings).toEqual([{ category: "fonts", detail: expect.stringContaining("damaged") }]);
  });

  it("finds ID conflicts between distinct files even if one has invalid data", async () => {
    const master = starterMaster();
    const valid = await inspectMasterHealthBytes(raw(master), "/original.master");
    const invalid = await inspectMasterHealthBytes(raw({ ...master, layers: "invalid" }), "/copy.master");
    expect(duplicateMasterHealthIds([valid, invalid])).toEqual([{ id: master.id, locations: ["/original.master", "/copy.master"] }]);
    expect(invalid.findings[0]).toEqual({ category: "data", detail: expect.stringContaining("missing layers") });
  });

  it("rejects non-finite or impossible physical dimensions and malformed default font IDs", async () => {
    const master = { ...starterMaster(), fontFamily: 42 };
    master.physical = { ...master.physical, labelWidthIn: -1, canDiameterIn: Infinity };
    const report = await inspectMasterHealth(master, {}, "dimensions.master");
    expect(report.findings).toEqual([
      { category: "data", detail: "Invalid master data: physical.labelWidthIn." },
      { category: "data", detail: "Invalid master data: physical.canDiameterIn." },
      { category: "data", detail: "Invalid master data: fontFamily." },
    ]);
  });

  it("does not confuse missing asset IDs with inherited Object properties", async () => {
    const master = starterMaster();
    master.layers.push({ ...image(), id: "prototype-art", role: "art", asset: "toString" });
    const report = await inspectMasterHealth(master, {}, "prototype.master");
    expect(report.findings).toEqual([{ category: "artwork", detail: expect.stringContaining("toString") }]);
  });
});
