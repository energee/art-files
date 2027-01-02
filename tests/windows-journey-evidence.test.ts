import { readFileSync } from "node:fs";
import fontkit from "@pdf-lib/fontkit";
import { strToU8, zipSync } from "fflate";
import { PDFDocument, PDFName } from "pdf-lib";
import { expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no declaration file
import { archiveDocument, printedText, valueText, verifyExport } from "../scripts/windows-journey-evidence.mjs";
import { registerWhiteInk, whiteFill } from "../src/pdf/whiteInk";

const name = "WINDOWS UNSAVED RECOVERY";
const abv = "7.3% alc by vol";
const font = readFileSync(new URL("./fixtures/fonts/SVN-Poppins-Regular.ttf", import.meta.url));

async function exportedPdf(text = `${name} ${abv}`, options: { width?: number; white?: boolean; overprint?: boolean } = {}) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const face = await doc.embedFont(font, { subset: true });
  const width = options.width ?? (8 + 2 * 0.0635) * 72;
  const height = (5 + 2 * 0.0635) * 72;
  const page = doc.addPage([width, height]);
  page.setTrimBox(0.0635 * 72, 0.0635 * 72, 8 * 72, 5 * 72);
  page.setBleedBox(0, 0, width, height);
  page.drawText(text, { font: face, size: 12, x: 24, y: 60 });
  // Deliberately put the expected name in metadata even for a wrong page.
  doc.setTitle(name);
  if (options.white !== false) {
    const ink = registerWhiteInk(doc, page);
    page.pushOperators(...ink.begin, ...whiteFill(1));
    page.drawRectangle({ x: 10, y: 10, width: 10, height: 10 });
    page.pushOperators(...ink.end);
    if (options.overprint === false) {
      const resources = page.node.Resources()!;
      resources.set(PDFName.of("ExtGState"), doc.context.obj({ GSW: { OP: false, op: false, OPM: 1 } }));
    }
  }
  return doc.save();
}

it("reads actual shipped master bytes and preserves multiline label values", () => {
  const shipped = archiveDocument(readFileSync(new URL("../masters/lolev.master", import.meta.url)), "master");
  expect(shipped.layers.some((layer: { id: string }) => layer.id === "name")).toBe(true);
  const values = { name: [{ text: "CAFÉ" }, { text: "WINDOWS" }], abv: "7.3" };
  const bytes = zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 3, masterId: shipped.id, values })) });
  const label = archiveDocument(bytes, "label");
  expect(label.masterId).toBe(shipped.id);
  expect(valueText(label.values.name)).toBe("CAFÉ\nWINDOWS");
  expect(valueText(label.values.abv)).toBe("7.3");
});

const approval = { approvedAt: 1712123400000, artwork: "a".repeat(64), dpi: 300, bleedIn: 0.125, cmyk: true, profile: "b".repeat(64), pair: false };

it.each([3, 4])("inspects v%s approved labels without dropping their approval record", formatVersion => {
  const document = { formatVersion, masterId: "approved", values: { name: "Reviewed art" }, approval };
  const bytes = zipSync({ "label.json": strToU8(JSON.stringify(document)) });
  expect(archiveDocument(bytes, "label")).toEqual(document);
});

it.each([undefined, null, {}, { ...approval, artwork: "broken" }, { ...approval, dpi: 0 },
  { ...approval, approvedAt: -1 }, { ...approval, bleedIn: -1 }, { ...approval, pair: "false" },
  { ...approval, cmyk: false }, { ...approval, profile: "broken" },
])("rejects malformed v4 approval evidence %#", invalid => {
  const bytes = zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 4, approval: invalid })) });
  expect(() => archiveDocument(bytes, "label")).toThrow("Expected an intact artwork approval");
});

it("rejects wrong document kinds and unsupported or truncated file bytes", () => {
  const bytes = zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 5 })) });
  expect(() => archiveDocument(bytes, "master")).toThrow("Missing master.json");
  expect(() => archiveDocument(bytes, "label")).toThrow("Expected a current-format document");
  expect(() => archiveDocument(bytes.subarray(0, 12), "label")).toThrow();
  const newerMaster = zipSync({ "master.json": strToU8(JSON.stringify({ formatVersion: 4 })) });
  expect(() => archiveDocument(newerMaster, "master")).toThrow("Expected a current-format document");
});

it("verifies emitted Unicode glyphs, press geometry and White Ink overprint", async () => {
  const bytes = await exportedPdf();
  const result = await verifyExport(bytes, [name, abv]);
  expect(result.text).toBe(`${name} ${abv}`);
  expect(result.plates).toContain("White Ink");
  const unicode = await PDFDocument.load(await exportedPdf("CAFÉ 73"));
  expect(printedText(unicode)).toBe("CAFÉ 73");
});

it("parses a real shipped print sample at its measured historical bleed", async () => {
  const bytes = readFileSync(new URL("./fixtures/print-pdf/lupula-print.pdf", import.meta.url));
  const result = await verifyExport(bytes, ["LUPULA", "6.5% alc by vol"], 4.56 / 72);
  expect(result.media).toMatchObject({ width: 585.12, height: 369.12 });
  expect(result.plates).toContain("White Ink");
});

it("does not accept a PDF whose metadata matches but printed content is stale", async () => {
  await expect(verifyExport(await exportedPdf("WINDOWS SAVED EDIT"), [name])).rejects.toThrow("Printed page is missing");
});

it("rejects changed page geometry, missing spot ink and disabled overprint", async () => {
  await expect(verifyExport(await exportedPdf(undefined, { width: 600 }), [name])).rejects.toThrow("pt, got");
  await expect(verifyExport(await exportedPdf(undefined, { white: false }), [name])).rejects.toThrow();
  await expect(verifyExport(await exportedPdf(undefined, { overprint: false }), [name])).rejects.toThrow("overprint is off");
});
