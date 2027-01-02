import { readFileSync } from "node:fs";
import { parsePrintSpec, verifyPrint, type PrintInput } from "./verify-print-lib";

const HELP = `Independent Captiva pre-delivery PDF validation

Usage:
  npx tsx scripts/verify-print.ts --combined final.pdf --spec intent.json --out evidence
  npx tsx scripts/verify-print.ts --art art.pdf --mask mask.pdf --spec intent.json --out evidence

Required: exactly one combined PDF OR an explicit art/mask pair; external JSON
press intent; a new/empty evidence directory. No label/master input is read.
Optional: --dpi 300 (Poppler barcode render), --plate-dpi 150 (GS plates/mask).
Both DPI values must be integers from 72 to 600. All coordinates are PDF points
(72 pt/in). Regions/samples use the top-left of the FULL page including bleed.

Example combined intent (adjust values/regions for YOUR approved print job):
{
  "trim": { "width": 576, "height": 360 },
  "bleed": 4.56,
  "plates": [
    { "name": "Black", "minCoverage": 0.001 },
    { "name": "White Ink", "minCoverage": 0.1,
      "samples": [{ "x": 20, "y": 20, "ink": 255, "tolerance": 3 }] }
  ],
  "barcodes": [{ "format": "UPCA", "value": "850051366224", "rotation": 0,
    "region": { "x": 30, "y": 200, "width": 140, "height": 90 } }]
}

Intent schema:
  trim.width/height: positive trim dimensions; bleed: per-side distance >= 0.
  plates: explicitly expected nonzero process ink(s), plus White Ink for
    combined. Names: Cyan, Magenta, Yellow, Black, White Ink. minCoverage is
    REQUIRED, 0..1 of full-page average ink; optional maxCoverage and samples.
    Samples: x/y points, ink 0..255 (0=no ink), tolerance 0..255 (default 3).
    All four actual CMYK plates must exist; combined also requires White Ink.
    Other actual spots fail. Unlisted process inks must have zero coverage;
    list every permitted process ink, even if its minCoverage is zero.
    At least one process ink needs minCoverage > 0.
  barcodes: REQUIRED array; [] explicitly requests NO barcode checks.
    Formats: UPCA (12 digits), EAN13 (13 digits), Code128, QRCode.
    value includes check digit where applicable; rotation is CLOCKWISE
    0/90/180/270 degrees as decoded, not an editor rotation value.
    region is x/y/width/height and must include the symbol AND quiet zones.
    Every listed symbol must decode exactly once with exact value/rotation.
    UPC-A reported as zero-prefixed EAN-13 is normalized to its 12 digits.
  Pair only: omit White Ink from plates; REQUIRE "mask" with minCoverage > 0,
    optional maxCoverage/samples (same schema). Its actual Poppler render
    must contain only blue/white tints, with blue interpreted as White Ink.
    mask.blue optionally declares the approved blue RGB triplet; default
    [0,156,215] (#009CD7). For a differently colored uploaded/profiled mask,
    explicitly provide its approved rendered blue. Color tolerance is 3/255.
  Unknown fields fail to catch misspelled expectations.

Always checks one page, explicit MediaBox/BleedBox/TrimBox, unclipped CropBox,
zero page rotation, no encryption, and embedded live fonts. Combined verifies
actual GS spot/process plates and compares process interiors with White Ink
on/off, requiring actual overlap. One-pixel process-edge differences must fit
a bidirectional local ink envelope, so losing a thin line cannot pass as an
edge difference. Accepted edge differences are reported, not claimed identical.
Pair makes NO overprint claim. This command reads no approved art reference;
font embedding alone does not prove typography or the intended font face.
Checks emitted PDF bytes and actual Poppler/GS renders, not generator state.

Requires existing Poppler (pdfinfo, pdffonts, pdftoppm), Ghostscript (gs) on
PATH and the project's local ZXing WASM. Missing tools, malformed/repaired
PDFs, absent required ink/codes and failed checks return exit 1. Bad CLI or
intent returns exit 2. Evidence includes report.json, input SHA-256 digests,
tool logs, original press TIFF plates, process/mask PNGs and barcode crops.
The input PDFs are never changed. No PDF/X, artwork bleed coverage, color,
stock, unlisted barcode or physical print/scanner certification is claimed.
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(HELP);
    return;
  }
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!["--combined", "--art", "--mask", "--spec", "--out", "--dpi", "--plate-dpi"].includes(key) || !value || value.startsWith("--") || flags.has(key)) {
      throw new Error(`Invalid, missing or duplicate argument '${key}'. Use --help for usage.`);
    }
    flags.set(key, value);
  }
  const combined = flags.get("--combined"), art = flags.get("--art"), mask = flags.get("--mask");
  if (!flags.has("--spec") || !flags.has("--out") || (combined ? art || mask : !art || !mask)) {
    throw new Error("Require --spec, --out, and either --combined OR both --art and --mask. Use --help.");
  }
  const input: PrintInput = combined ? { combined } : { art: art!, mask: mask! };
  const spec = parsePrintSpec(JSON.parse(readFileSync(flags.get("--spec")!, "utf8")), combined ? "combined" : "pair");
  const dpi = flags.has("--dpi") ? Number(flags.get("--dpi")) : undefined;
  const plateDpi = flags.has("--plate-dpi") ? Number(flags.get("--plate-dpi")) : undefined;
  const report = await verifyPrint({ input, spec, out: flags.get("--out")!, dpi, plateDpi });
  for (const check of report.checks) {
    console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name}: ${typeof check.detail === "string" ? check.detail : JSON.stringify(check.detail)}`);
  }
  for (const limitation of report.limitations) console.log(`SCOPE ${limitation}`);
  console.log(`${report.ok ? "PASS" : "FAIL"} ${report.mode} delivery validation; evidence: ${flags.get("--out")}/report.json`);
  process.exitCode = report.ok ? 0 : 1;
}

main().catch(error => {
  console.error(`ERROR ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});
