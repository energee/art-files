import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cmyk, PDFDict, PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, expect, it } from "vitest";
import { parsePrintSpec, verifyPrint, type PrintReport, type PrintSpec } from "../scripts/verify-print-lib";
import { buildArtPdf, buildMaskPdf, buildPrintPdf } from "../src/pdf/build";
import { assets, lolevPlan } from "./fixtures";

const root = resolve(dirname(import.meta.url.replace("file://", "")), "..");
const dir = process.env.PRINT_VERIFY_EVIDENCE || mkdtempSync(join(tmpdir(), "captiva-print-check-"));
const combined = join(dir, "combined.pdf"), art = join(dir, "art.pdf"), mask = join(dir, "mask.pdf");
let spec: PrintSpec, pairSpec: PrintSpec;

beforeAll(async () => {
  const items = (await lolevPlan({ extra: [
    { id: "horizontal-code", name: "Retail", kind: "barcode", enabled: true, anchor: "left", x: 50, y: 130,
      symbology: "upc-a", value: "850051366224", moduleW: 1, h: 40, solidBackground: true,
      style: { fill: "cmyk(0,0,0,100)", layer: "metallic" } },
    { id: "vertical-code", name: "Lot", kind: "barcode", enabled: true, anchor: "left", x: 340, y: 150,
      symbology: "code-128", value: "LOT-2027", rotation: 90, moduleW: 1, h: 35, solidBackground: true,
      style: { fill: "cmyk(0,0,0,100)", layer: "metallic" } },
    { id: "ean-code", name: "EAN", kind: "barcode", enabled: true, anchor: "left", x: 50, y: 260,
      symbology: "ean-13", value: "4006381333931", moduleW: 1, h: 40, solidBackground: true,
      style: { fill: "cmyk(0,0,0,100)", layer: "metallic" } },
    { id: "qr-code", name: "QR", kind: "qr", enabled: true, anchor: "left", x: 440, y: 45,
      value: "https://example.com/approved-print", size: 80, qrStyle: "square",
      style: { fill: "cmyk(0,0,0,100)", layer: "white" } },
  ] })).filter(item => ["horizontal-code", "vertical-code", "ean-code", "qr-code"].includes(item.id));
  items.unshift({ kind: "paths", id: "cyan-art", x: 30, y: 30, paths: ["M0 0H150V50H0Z"], fill: "cmyk(80,0,0,0)", layer: "metallic", stroke: null });
  const input = { ...assets, geometry: { bleedIn: 4.56 / 72, dpi: 600 } };
  const page = { x: 0, y: 0, width: 585.12, height: 369.12 };
  spec = parsePrintSpec({ trim: { width: 576, height: 360 }, bleed: 4.56,
    plates: [{ name: "Cyan", minCoverage: 0.02, samples: [{ x: 50, y: 45, ink: 204 }] },
      { name: "Black", minCoverage: 0.001 }, { name: "White Ink", minCoverage: 0.9 }],
    barcodes: [{ format: "UPCA", value: "850051366224", rotation: 0, region: page },
      { format: "Code128", value: "LOT-2027", rotation: 270, region: page },
      { format: "EAN13", value: "4006381333931", rotation: 0, region: page },
      { format: "QRCode", value: "https://example.com/approved-print", rotation: 0, region: page }],
  }, "combined");
  pairSpec = parsePrintSpec({ ...spec, plates: spec.plates.filter(p => p.name !== "White Ink"), mask: { minCoverage: 0.9 } }, "pair");
  writeFileSync(combined, await buildPrintPdf(items, input));
  writeFileSync(art, await buildArtPdf(items, input));
  writeFileSync(mask, await buildMaskPdf(items, input));
  writeFileSync(join(dir, "combined-spec.json"), JSON.stringify(spec, null, 2));
  writeFileSync(join(dir, "pair-spec.json"), JSON.stringify(pairSpec, null, 2));
});

afterAll(() => { if (!process.env.PRINT_VERIFY_EVIDENCE) rmSync(dir, { recursive: true, force: true }); });

function failed(report: PrintReport): string {
  return report.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join("\n");
}

it("validates emitted combined PDF geometry, embedded fonts, actual overprinting spot ink and decoded rotated barcodes", async () => {
  const report = await verifyPrint({ input: { combined }, spec, out: join(dir, "combined-pass"), dpi: 150 });
  expect(report.ok, failed(report)).toBe(true);
  expect(report.checks.find(check => check.name === "White Ink overprint on actual plates")?.detail).toMatchObject({ processInteriorDifferences: 0 });
  expect(report.checks.find(check => check.name === "combined: embedded fonts")?.detail).toMatchObject({ count: 1, embedded: 1 });
  expect(report.checks.find(check => check.name === "expected barcode decoding")?.detail).toHaveLength(4);
}, 20_000);

it("validates an explicit art/mask pair without claiming combined spot overprint", async () => {
  const report = await verifyPrint({ input: { art, mask }, spec: pairSpec, out: join(dir, "pair-pass"), dpi: 150 });
  expect(report.ok, failed(report)).toBe(true);
  expect(report.checks.find(check => check.name === "separate mask render and expected ink")?.ok).toBe(true);
  expect(report.checks.some(check => check.name.includes("overprint"))).toBe(false);
}, 20_000);

it("rejects the real PDF when the externally expected bleed is wrong", async () => {
  const wrong = { ...spec, bleed: 9 };
  const report = await verifyPrint({ input: { combined }, spec: wrong, out: join(dir, "wrong-bleed"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/MediaBox: expected/);
}, 20_000);

it("rejects a wrong explicit trim even when the media and bleed dimensions are unchanged", async () => {
  const document = await PDFDocument.load(readFileSync(combined));
  document.getPages()[0].setTrimBox(5.56, 4.56, 574, 360);
  const file = join(dir, "wrong-trim.pdf");
  writeFileSync(file, await document.save());
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "wrong-trim"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/TrimBox: expected/);
}, 20_000);

it("rejects unexpected process ink even when all required ink is present", async () => {
  const document = await PDFDocument.load(readFileSync(combined));
  document.getPages()[0].drawRectangle({ x: 200, y: 100, width: 40, height: 40, color: cmyk(0, 1, 0, 0) });
  const file = join(dir, "extra-magenta.pdf");
  writeFileSync(file, await document.save());
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "extra-magenta"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/Magenta: ink coverage .* outside expected \[0, 0\]/);
}, 20_000);

it("rejects actual missing White Ink instead of trusting a declared layer/resource", async () => {
  const document = await PDFDocument.load(readFileSync(combined));
  const page = document.getPages()[0], resources = page.node.Resources()!;
  const state = resources.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
  state.set(PDFName.of("ca"), document.context.obj(0));
  const file = join(dir, "missing-ink.pdf");
  writeFileSync(file, await document.save());
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "missing-ink"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/White Ink: ink coverage 0\.000000/);
}, 20_000);

it("rejects knockout White Ink based on actual process plate damage", async () => {
  const document = await PDFDocument.load(readFileSync(combined));
  const state = document.getPages()[0].node.Resources()!.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
  state.set(PDFName.of("OP"), document.context.obj(false));
  state.set(PDFName.of("op"), document.context.obj(false));
  const file = join(dir, "knockout.pdf");
  writeFileSync(file, await document.save());
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "knockout"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/White Ink changes \d+ process-interior pixels/);
}, 20_000);

it("rejects knockout of thin process artwork with no interior pixels", async () => {
  const bytes = await buildPrintPdf([
    { kind: "paths", id: "hairline", x: 30, y: 30, paths: ["M0 0H0.4V80H0Z"],
      fill: "cmyk(80,0,0,0)", layer: "metallic", stroke: null },
  ], { ...assets, geometry: { bleedIn: 4.56 / 72, dpi: 600 } });
  const document = await PDFDocument.load(bytes);
  const state = document.getPages()[0].node.Resources()!.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
  state.set(PDFName.of("OP"), document.context.obj(false));
  state.set(PDFName.of("op"), document.context.obj(false));
  const file = join(dir, "thin-knockout.pdf");
  writeFileSync(file, await document.save());
  const thinSpec = parsePrintSpec({ ...spec, plates: [
    { name: "Cyan", minCoverage: 0.00001 }, { name: "White Ink", minCoverage: 0.9 },
  ], barcodes: [] }, "combined");
  const report = await verifyPrint({ input: { combined: file }, spec: thinSpec, out: join(dir, "thin-knockout"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/White Ink changes \d+ process-edge pixels beyond the bidirectional/);
}, 20_000);

it.each(["value", "rotation"] as const)("rejects a wrong expected barcode %s from actual rendered bars", async field => {
  const wrong = structuredClone(spec);
  wrong.barcodes[0] = { ...wrong.barcodes[0], [field]: field === "value" ? "850051366040" : 90 };
  const report = await verifyPrint({ input: { combined }, spec: wrong, out: join(dir, `wrong-code-${field}`), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/Barcode 1: expected UPCA/);
}, 20_000);

it("rejects an absent actual spot plate even if process art is a valid PDF", async () => {
  const report = await verifyPrint({ input: { combined: art }, spec, out: join(dir, "absent-spot"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/Expected actual plates .*White Ink/);
}, 20_000);

it("rejects a missing barcode rather than reading text or assuming the expected value", async () => {
  const missing = structuredClone(spec);
  missing.barcodes[0].region = { x: 200, y: 20, width: 50, height: 50 };
  const report = await verifyPrint({ input: { combined }, spec: missing, out: join(dir, "absent-code"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/found \[\]/);
}, 20_000);

it("rejects live unembedded fonts despite otherwise valid print output", async () => {
  const document = await PDFDocument.load(readFileSync(combined));
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.getPages()[0].drawText("Unembedded", { x: 200, y: 20, font, size: 10 });
  const file = join(dir, "unembedded-font.pdf");
  writeFileSync(file, await document.save());
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "unembedded-font"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/Unembedded font: Helvetica/);
}, 20_000);

it("rejects process artwork supplied as the separate mask", async () => {
  const report = await verifyPrint({ input: { art, mask: art }, spec: pairSpec, out: join(dir, "wrong-mask"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/outside blue\/white tints/);
}, 20_000);

it("does not claim barcode proof when an explicit empty array requests no barcode checks", async () => {
  const report = await verifyPrint({ input: { combined }, spec: { ...spec, barcodes: [] }, out: join(dir, "no-code-request"), dpi: 150 });
  expect(report.ok, failed(report)).toBe(true);
  expect(report.checks.some(check => check.name === "expected barcode decoding")).toBe(false);
  expect(report.limitations).toContain("Barcode checks NOT REQUESTED (explicit empty barcodes array).");
}, 20_000);

it("reports malformed files without passing unreachable checks", async () => {
  const file = join(dir, "malformed.pdf");
  writeFileSync(file, "%PDF-1.7\nnot a PDF\n%%EOF\n");
  const report = await verifyPrint({ input: { combined: file }, spec, out: join(dir, "malformed"), dpi: 150 });
  expect(report.ok).toBe(false);
  expect(failed(report)).toMatch(/pdfinfo failed/);
  expect(report.checks.some(check => check.name === "expected barcode decoding")).toBe(false);
});

it("returns nonzero CLI status for a missing dependency, with actionable diagnostics", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/verify-print.ts", "--combined", combined,
    "--spec", join(dir, "combined-spec.json"), "--out", join(dir, "missing-dependency")],
  { cwd: root, env: { ...process.env, PATH: "/nonexistent" }, encoding: "utf8", timeout: 10_000 });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toMatch(/FAIL dependencies: pdfinfo:.*Install Poppler/);
});

it("rejects absent/typoed expectations rather than inventing checks", () => {
  expect(() => parsePrintSpec({ ...spec, barcodes: undefined }, "combined")).toThrow(/barcodes/);
  expect(() => parsePrintSpec({ ...spec, bleedIn: 0.0635 }, "combined")).toThrow(/unknown field 'bleedIn'/);
  expect(() => parsePrintSpec({ ...spec, plates: spec.plates.filter(p => p.name !== "White Ink") }, "combined")).toThrow(/require White Ink/);
  expect(() => parsePrintSpec({ ...pairSpec, mask: undefined }, "pair")).toThrow(/mask coverage expectations/);
});
