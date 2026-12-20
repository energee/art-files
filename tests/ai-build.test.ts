import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { expect, it } from "vitest";
import { buildAiFile, buildPrintPdf } from "../src/pdf/build";
import { assets, contentStreamText, lolevPlan } from "./fixtures";

it("builds the real label as filled vectors with no live or orphaned fonts", async () => {
  const bytes = await buildAiFile(await lolevPlan(), assets);
  const doc = await PDFDocument.load(bytes);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFRawStream ? obj.dict : obj;
    if (!(dict instanceof PDFDict)) continue;
    expect(String(dict.get(PDFName.of("Type")))).not.toMatch(/^\/(Font|FontDescriptor)$/);
    expect(dict.keys().map(String)).not.toContainEqual(expect.stringMatching(/^\/FontFile[23]?$/));
    expect(String(dict.get(PDFName.of("Subtype")))).not.toBe("/Image");
  }
  const stream = await contentStreamText(bytes);
  const plates = stream.split("/OC /OCW BDC");
  expect(plates).toHaveLength(2);
  for (const plate of plates) {
    expect(plate).not.toMatch(/\b(?:BT|Tf|Tj|TJ|Tr)\b|^(?:S|s|B|B\*|b|b\*)$/m);
    expect(plate).toMatch(/^f$/m);
    expect(plate).toMatch(/ c$/m);
  }
  expect(plates[1]).toContain("/GSW gs");
  expect(plates[1]).toContain("/CSW cs\n1 scn");
  expect(plates[1]).toContain("/CSW cs\n0 scn");
  const resources = doc.getPage(0).node.Resources()!;
  const white = resources.lookup(PDFName.of("Properties"), PDFDict).lookup(PDFName.of("OCW"), PDFDict);
  expect(String(white.get(PDFName.of("Type")))).toBe("/OCG");
  expect(String(white.get(PDFName.of("Name")))).toBe("(White Ink)");
  const groups = doc.catalog.lookup(PDFName.of("OCProperties"), PDFDict).lookup(PDFName.of("OCGs"), PDFArray);
  expect(groups.lookup(0)).toBe(white);
  const gs = resources.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
  for (const flag of ["OP", "op"]) expect(String(gs.get(PDFName.of(flag)))).toBe("true");
  expect(String(resources.lookup(PDFName.of("ColorSpace"), PDFDict).lookup(PDFName.of("CSW"))))
    .toMatch(/^\[ \/Separation \/White#20Ink \/DeviceCMYK/);
});

it("uses the print page boxes and bleed shift from the job, not the live settings", async () => {
  const job = { ...assets, geometry: { bleedIn: 0.125, dpi: 300 } };
  const boxes = async (bytes: Uint8Array) => {
    const page = (await PDFDocument.load(bytes)).getPage(0);
    return [page.getMediaBox(), page.getBleedBox(), page.getTrimBox()];
  };
  const ai = await buildAiFile([], job);
  const print = await buildPrintPdf([], job);
  const aiBoxes = await boxes(ai);
  expect(aiBoxes).toEqual(await boxes(print));
  expect(aiBoxes[2]).toMatchObject({ x: 9, y: 9, width: 576, height: 360 });
  expect(await contentStreamText(ai)).toBe(await contentStreamText(print));
});

it("rejects absent font families instead of substituting the default face", async () => {
  await expect(buildAiFile([{
    kind: "text", id: "title", text: "B", x: 0, y: 20, w: 12, size: 20, face: "bold", fontFamily: "imported:missing",
    tracking: 0, rotated: false, fill: "#000000", layer: "white", stroke: null,
  }], assets)).rejects.toThrow(/imported:missing/);
});
