// font-carry.test.ts — imported fonts travel with the document (font import
// task 9): an opened file's font is registered only when its bytes hash to
// the id it is stored under (one file must not swap glyphs into another tab's
// font), the ids a .master and a .label must carry are the ones their layers
// name, and an in-session edit may set a master layer to a font the tab
// carries. The App-level open, save and recovery flows are in
// font-carry-dom.test.tsx.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { importedFontId, readImportedFont } from "../src/fontImport";
import { importedFontBundle, importedFamilies, registerImportedFont, registerImportedFonts } from "../src/fonts";
import type { FontAsset } from "../src/labelfile";
import { learnChoice } from "../src/model/editLabel";
import { masterFontIds, patchLayer, referencedFontIds } from "../src/model/editLayers";
import { applyPromotions, masterChanges } from "../src/model/editSave";
import type { LabelFile, Master, TextLayer } from "../src/model/layers";
import { lolevMaster } from "./fixtures/lolevMaster";

const fixture = (file: string): FontAsset =>
  ({ name: file, bytes: new Uint8Array(readFileSync(`tests/fixtures/fonts/${file}`)) });
const svn = () => readImportedFont([fixture("SVN-Poppins-Bold.ttf")]);
const label = (overrides?: LabelFile["overrides"]): LabelFile =>
  ({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {}, ...overrides ? { overrides } : {} });

describe("importedFontId", () => {
  it("is the id readImportedFont minted for the same faces", async () => {
    const { id, font } = await svn();
    expect(await importedFontId(font)).toBe(id);
  });
});

describe("registerImportedFont", () => {
  it("refuses a font whose bytes do not hash to its id", async () => {
    const { font } = await svn();
    await expect(registerImportedFont("imported:0123456789abcdef0123456789abcdef", font)).rejects.toThrow(`This file's font ${font.family} is damaged.`);
    expect(importedFamilies().has("imported:0123456789abcdef0123456789abcdef")).toBe(false);
  });

  // A crafted file naming a REGISTERED id with other bytes is refused too:
  // registration is idempotent per id, so it must not pass as "already there".
  it("refuses other bytes under an id already registered", async () => {
    const { id, font } = await svn();
    await registerImportedFont(id, font);
    const regular = await readImportedFont([fixture("SVN-Poppins-Regular.ttf")]);
    await expect(registerImportedFonts({ [id]: regular.font })).rejects.toThrow("is damaged");
  });

  // A real SHA-256 collision can't be built, so the hash is stubbed to give
  // two different fonts one id: the second must still be refused.
  it("refuses a font whose hash collides, including concurrent registration", async () => {
    vi.resetModules();
    vi.doMock("../src/fontImport", async (real) => ({
      ...await real<typeof import("../src/fontImport")>(),
      importedFontId: async () => "imported:0123456789abcdef0123456789abcdef",
    }));
    try {
      const fonts = await import("../src/fonts");
      const id = "imported:0123456789abcdef0123456789abcdef";
      const first = (await svn()).font;
      const regular = await readImportedFont([fixture("SVN-Poppins-Regular.ttf")]);
      const results = await Promise.allSettled([
        fonts.registerImportedFont(id, first),
        fonts.registerImportedFont(id, regular.font),
      ]);
      expect(results[0].status).toBe("fulfilled");
      expect(results[1]).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("is damaged") }) });
      expect(fonts.importedFontBundle([id])).toEqual({ [id]: first });
      await expect(fonts.registerImportedFont(id, regular.font)).rejects.toThrow("is damaged");
      await expect(fonts.registerImportedFont(id, (await svn()).font)).resolves.toBeUndefined();
    } finally {
      vi.doUnmock("../src/fontImport");
      vi.resetModules();
    }
  });

  it("does not retain a font whose metadata cannot be parsed", async () => {
    const face = { name: "damaged.ttf", bytes: new Uint8Array([0, 1, 0, 0]) };
    const font = { family: "Damaged", faces: { regular: face, semibold: face, bold: face } };
    const id = await importedFontId(font);
    await expect(registerImportedFont(id, font)).rejects.toThrow();
    expect(importedFamilies().has(id)).toBe(false);
    expect(importedFontBundle([id])).toBeUndefined();
    await expect(registerImportedFont(id, font)).rejects.toThrow();
  });

  it("registers a font whose bytes match, and bundles it back for a save", async () => {
    const { id, font } = await svn();
    await registerImportedFonts({ [id]: font });
    expect(importedFamilies().get(id)?.label).toBe(font.family);
    expect(importedFontBundle([id])).toEqual({ [id]: font });
    expect(importedFontBundle([])).toBeUndefined();
  });
});

describe("the fonts a file must carry", () => {
  it("are the imported ids the master's default, layers and variants name", () => {
    const m = lolevMaster();
    const withFonts: Master = {
      ...m, fontFamily: "imported:aaaaaaaaaaaa",
      layers: m.layers.map((l) => l.id === "name" ? { ...l, fontFamily: "imported:bbbbbbbbbbbb" } as TextLayer : l),
      variants: [...m.variants, { id: "x", name: "X", layers: { name: { fontFamily: "imported:cccccccccccc" } } }],
    };
    expect(masterFontIds(withFonts)).toEqual(new Set(["imported:aaaaaaaaaaaa", "imported:bbbbbbbbbbbb", "imported:cccccccccccc"]));
    expect(masterFontIds(m)).toEqual(new Set());
  });

  it("for a label, add the ids its overrides name", () => {
    const ids = referencedFontIds(lolevMaster(), label({ name: { fontFamily: "imported:dddddddddddd" }, style: { fontFamily: "barlow-condensed" } }));
    expect(ids).toEqual(new Set(["imported:dddddddddddd"]));
  });
});

describe("editing a master with imported fonts", () => {
  it("sets a master layer to an imported font the tab carries", async () => {
    const { id } = await svn();
    const m = patchLayer(lolevMaster(), "name", { fontFamily: id }, new Set([id]));
    expect((m.layers.find((l) => l.id === "name") as TextLayer).fontFamily).toBe(id);
    expect(() => patchLayer(lolevMaster(), "name", { fontFamily: id })).toThrow(`unknown font family "${id}"`);
  });

  it("promotes a label's imported font onto the master", async () => {
    const { id } = await svn();
    const master = lolevMaster();
    const l = label({ name: { fontFamily: id } });
    const promote = masterChanges(master, master, l).filter((c) => c.kind === "promote");
    expect(promote.length).toBeGreaterThan(0);
    const out = applyPromotions(master, l, promote, undefined, new Set([id]));
    expect((out.master.layers.find((x) => x.id === "name") as TextLayer).fontFamily).toBe(id);
  });

  // A master that already names an imported font keeps validating through an
  // edit that does not touch it (the editor passes no font set there).
  it("keeps a font the master already names through another edit", async () => {
    const { id } = await svn();
    const m = lolevMaster();
    const named = { ...m, layers: m.layers.map((l) => l.id === "name" ? { ...l, fontFamily: id } as TextLayer : l) };
    const choiceLayer = named.layers.find((l) => l.kind === "text" && l.choices)!;
    const learned = learnChoice(named, choiceLayer.id, "New audited style");
    expect(learned.layers.find((l) => l.id === choiceLayer.id)?.choices)
      .toEqual([...choiceLayer.choices!, { value: "New audited style" }]);
    expect((learned.layers.find((l) => l.id === "name") as TextLayer).fontFamily).toBe(id);
    const patched = patchLayer(named, "name", { placeholder: "Beer" });
    expect(patched.layers.find((l) => l.id === "name")).toMatchObject({ fontFamily: id, placeholder: "Beer" });
  });
});
