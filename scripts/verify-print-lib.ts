import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, openAsBlob, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { PNG } from "pngjs";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

const PROCESS = ["Cyan", "Magenta", "Yellow", "Black"];
const FORMATS = ["UPCA", "EAN13", "Code128", "QRCode"] as const;
type Format = typeof FORMATS[number];
interface Sample { x: number; y: number; ink: number; tolerance: number }
interface Coverage { minCoverage: number; maxCoverage?: number; samples: Sample[] }
interface PlateSpec extends Coverage { name: string }
interface MaskSpec extends Coverage { blue: [number, number, number] }
interface Region { x: number; y: number; width: number; height: number }
interface BarcodeSpec { format: Format; value: string; rotation: number; region: Region }
export interface PrintSpec {
  trim: { width: number; height: number };
  bleed: number;
  plates: PlateSpec[];
  barcodes: BarcodeSpec[];
  mask?: MaskSpec;
}
export type PrintInput = { combined: string; art?: never; mask?: never } | { combined?: never; art: string; mask: string };
export interface VerifyOptions { input: PrintInput; spec: PrintSpec; out: string; dpi?: number; plateDpi?: number }
interface Raster { width: number; height: number; data: Buffer }
interface Check { name: string; ok: boolean; detail: unknown }
export interface PrintReport {
  ok: boolean;
  mode: "combined" | "pair";
  inputs: { path: string; sha256: string }[];
  spec: PrintSpec;
  dpi: number;
  plateDpi: number;
  checks: Check[];
  limitations: string[];
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function object(value: unknown, keys: string[], label: string): Record<string, unknown> {
  requireCondition(value !== null && typeof value === "object" && !Array.isArray(value), `${label}: expected an object`);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) requireCondition(keys.includes(key), `${label}: unknown field '${key}'`);
  return record;
}

function number(value: unknown, label: string, min = 0, max = Infinity): number {
  requireCondition(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max,
    `${label}: expected a finite number from ${min} to ${max}`);
  return value;
}

function coverage(value: Record<string, unknown>, label: string): Coverage {
  const minCoverage = number(value.minCoverage, `${label}.minCoverage`, 0, 1);
  const maxCoverage = value.maxCoverage === undefined ? undefined : number(value.maxCoverage, `${label}.maxCoverage`, minCoverage, 1);
  requireCondition(value.samples === undefined || Array.isArray(value.samples), `${label}.samples: expected an array`);
  const samples = ((value.samples ?? []) as unknown[]).map((sample, i) => {
    const s = object(sample, ["x", "y", "ink", "tolerance"], `${label}.samples[${i}]`);
    return { x: number(s.x, "sample.x"), y: number(s.y, "sample.y"), ink: number(s.ink, "sample.ink", 0, 255),
      tolerance: s.tolerance === undefined ? 3 : number(s.tolerance, "sample.tolerance", 0, 255) };
  });
  return { minCoverage, ...(maxCoverage === undefined ? {} : { maxCoverage }), samples };
}

/** The spec is external press intent, never inferred from a label or generator state. */
export function parsePrintSpec(value: unknown, mode: "combined" | "pair"): PrintSpec {
  const s = object(value, ["trim", "bleed", "plates", "barcodes", "mask"], "spec");
  const trim = object(s.trim, ["width", "height"], "trim");
  const width = number(trim.width, "trim.width", 0.01), height = number(trim.height, "trim.height", 0.01);
  const bleed = number(s.bleed, "bleed");
  const pageWidth = width + bleed * 2, pageHeight = height + bleed * 2;
  requireCondition(Array.isArray(s.plates) && s.plates.length > 0, "plates: explicitly list expected ink coverage");
  const plates = s.plates.map((value, i) => {
    const plate = object(value, ["name", "minCoverage", "maxCoverage", "samples"], `plates[${i}]`);
    requireCondition(typeof plate.name === "string" && [...PROCESS, "White Ink"].includes(plate.name), `plates[${i}].name: expected a process ink or 'White Ink'`);
    return { name: plate.name, ...coverage(plate, `plates[${i}]`) };
  });
  requireCondition(new Set(plates.map(p => p.name)).size === plates.length, "plates: duplicate ink names");
  requireCondition(plates.some(p => PROCESS.includes(p.name) && p.minCoverage > 0), "plates: require nonzero expected coverage for at least one process ink");
  if (mode === "combined") {
    requireCondition(plates.some(p => p.name === "White Ink" && p.minCoverage > 0), "combined: require White Ink with nonzero minCoverage");
    requireCondition(s.mask === undefined, "combined: mask spec belongs to an explicit art/mask pair");
  } else {
    requireCondition(!plates.some(p => p.name === "White Ink"), "pair: art must not contain White Ink; use mask expectations instead");
    requireCondition(s.mask !== undefined, "pair: mask coverage expectations are required");
  }
  requireCondition(Array.isArray(s.barcodes), "barcodes: explicitly supply an array (empty means barcode checks not requested)");
  const barcodes = s.barcodes.map((value, i): BarcodeSpec => {
    const code = object(value, ["format", "value", "rotation", "region"], `barcodes[${i}]`);
    requireCondition(FORMATS.includes(code.format as Format), `barcodes[${i}].format: use ${FORMATS.join(", ")}`);
    requireCondition(typeof code.value === "string" && code.value.length > 0, `barcodes[${i}].value: expected a nonempty string`);
    if (code.format === "UPCA") requireCondition(/^\d{12}$/.test(code.value), "UPCA value must contain exactly 12 digits including its check digit");
    if (code.format === "EAN13") requireCondition(/^\d{13}$/.test(code.value), "EAN13 value must contain exactly 13 digits including its check digit");
    requireCondition([0, 90, 180, 270].includes(code.rotation as number), `barcodes[${i}].rotation: expected clockwise 0, 90, 180 or 270`);
    const r = object(code.region, ["x", "y", "width", "height"], `barcodes[${i}].region`);
    const region = { x: number(r.x, "region.x"), y: number(r.y, "region.y"),
      width: number(r.width, "region.width", 0.01), height: number(r.height, "region.height", 0.01) };
    requireCondition(region.x + region.width <= pageWidth && region.y + region.height <= pageHeight, `barcodes[${i}].region extends outside expected page`);
    return { format: code.format as Format, value: code.value, rotation: code.rotation as number, region };
  });
  let mask: MaskSpec | undefined;
  if (s.mask !== undefined) {
    const value = object(s.mask, ["minCoverage", "maxCoverage", "samples", "blue"], "mask");
    const blue = value.blue ?? [0, 156, 215];
    requireCondition(Array.isArray(blue) && blue.length === 3, "mask.blue: expected an RGB array");
    const channels = blue.map((channel, i) => number(channel, `mask.blue[${i}]`, 0, 255));
    requireCondition(channels[0] < 255 && channels[2] > channels[0] && channels[2] > channels[1], "mask.blue: expected a nonwhite blue ink color");
    mask = { ...coverage(value, "mask"), blue: channels as [number, number, number] };
    requireCondition(mask.minCoverage > 0, "mask: require nonzero minCoverage");
  }
  for (const expected of [...plates, ...(mask ? [mask] : [])]) for (const sample of expected.samples) {
    requireCondition(sample.x < pageWidth && sample.y < pageHeight, "ink sample lies outside expected page");
  }
  return { trim: { width, height }, bleed, plates, barcodes, ...(mask ? { mask } : {}) };
}

function command(bin: string, args: string[], out: string, label: string): string {
  const result = spawnSync(bin, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } });
  writeFileSync(join(out, `${label}.log`), `$ ${bin} ${args.join(" ")}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  requireCondition(!result.error, `${bin}: ${result.error?.message}. Install Poppler (pdfinfo, pdffonts, pdftoppm) and Ghostscript on PATH.`);
  requireCondition(result.status === 0, `${bin} failed (${result.signal ?? result.status}): ${(result.stderr || result.stdout).trim()}; see ${label}.log`);
  const diagnostics = result.stderr + (bin === "gs" ? result.stdout : "");
  requireCondition(!/\b(error|warning|repair(?:ed|ing)?|damaged|invalid|syntax)\b/i.test(diagnostics), `${bin} reported a PDF diagnostic: ${diagnostics.trim()}; see ${label}.log`);
  return result.stdout;
}

function geometry(doc: PDFDocument, spec: PrintSpec): unknown {
  requireCondition(doc.getPageCount() === 1, `Expected one page, found ${doc.getPageCount()}`);
  const page = doc.getPages()[0];
  requireCondition(page.getRotation().angle === 0, "Page /Rotate must be 0; rotate artwork rather than the delivery page");
  requireCondition(page.node.get(PDFName.of("UserUnit")) === undefined, "Non-default /UserUnit is not supported for press geometry");
  const expected = {
    MediaBox: [0, 0, spec.trim.width + 2 * spec.bleed, spec.trim.height + 2 * spec.bleed],
    BleedBox: [0, 0, spec.trim.width + 2 * spec.bleed, spec.trim.height + 2 * spec.bleed],
    TrimBox: [spec.bleed, spec.bleed, spec.trim.width + spec.bleed, spec.trim.height + spec.bleed],
  };
  const actual: Record<string, number[]> = {};
  for (const [name, coordinates] of Object.entries(expected)) {
    const box = page.node.lookupMaybe(PDFName.of(name), PDFArray);
    requireCondition(box, `Missing explicit /${name}; export with press trim and bleed boxes`);
    const values = box.asArray().map(v => Number(v.toString()));
    requireCondition(values.length === 4 && values.every((v, i) => Number.isFinite(v) && Math.abs(v - coordinates[i]) <= 0.02),
      `${name}: expected [${coordinates.join(", ")}] pt, found [${values.join(", ")}] pt. Check export bleed and page dimensions.`);
    actual[name] = values;
  }
  const crop = page.getCropBox(), media = expected.MediaBox;
  requireCondition([crop.x, crop.y, crop.x + crop.width, crop.y + crop.height].every((v, i) => Math.abs(v - media[i]) <= 0.02), "CropBox clips or extends the delivery page");
  return actual;
}

function fonts(file: string, out: string, label: string): unknown {
  const listing = command("pdffonts", [file], out, `${label}-fonts`);
  const rows = listing.trimEnd().split(/\r?\n/).slice(2).filter(row => row.trim());
  for (const row of rows) {
    const parsed = /\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(row);
    requireCondition(parsed, `Unrecognized pdffonts result: ${row}`);
    requireCondition(parsed[1] === "yes", `Unembedded font: ${row.trim()}. Embed the font or outline the text before delivery.`);
  }
  return { count: rows.length, embedded: rows.length, names: rows.map(row => row.trim().split(/\s+/, 1)[0]),
    note: rows.length ? "All listed fonts are embedded" : "No live fonts; outlined/raster text is not font-embedding proof" };
}

function readTiff(file: string): Raster {
  const bytes = readFileSync(file);
  const order = bytes.toString("ascii", 0, 2);
  requireCondition(order === "II" || order === "MM", `${file}: unsupported TIFF byte order`);
  const u16 = (at: number) => order === "II" ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  const u32 = (at: number) => order === "II" ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  requireCondition(u16(2) === 42, `${file}: unsupported TIFF header`);
  const ifd = u32(4), tags = new Map<number, number[]>();
  for (let i = 0; i < u16(ifd); i++) {
    const at = ifd + 2 + 12 * i, tag = u16(at), type = u16(at + 2), count = u32(at + 4);
    if (![256, 257, 258, 259, 262, 273, 277, 279].includes(tag)) continue;
    requireCondition(type === 3 || type === 4, `${file}: unsupported TIFF tag ${tag}`);
    const size = type === 3 ? 2 : 4, start = count * size <= 4 ? at + 8 : u32(at + 8);
    tags.set(tag, Array.from({ length: count }, (_, n) => type === 3 ? u16(start + n * size) : u32(start + n * size)));
  }
  for (const [tag, expected] of [[258, 8], [259, 1], [277, 1]]) {
    if (tag === 277 && !tags.has(tag)) continue;
    requireCondition(tags.get(tag)?.length === 1 && tags.get(tag)![0] === expected, `${file}: unsupported TIFF tag ${tag}`);
  }
  const width = tags.get(256)?.[0], height = tags.get(257)?.[0], offsets = tags.get(273), counts = tags.get(279);
  requireCondition(width && height && offsets && counts && offsets.length === counts.length, `${file}: incomplete TIFF dimensions/strips`);
  const strips = offsets.map((at, i) => {
    requireCondition(at + counts[i] <= bytes.length, `${file}: truncated TIFF strip`);
    return bytes.subarray(at, at + counts[i]);
  });
  const data = strips.length === 1 ? strips[0] : Buffer.concat(strips);
  requireCondition(data.length === width * height, `${file}: incomplete TIFF pixels`);
  const photometric = tags.get(262)?.[0];
  requireCondition(photometric === 0 || photometric === 1, `${file}: unsupported TIFF photometric interpretation`);
  if (photometric === 0) for (let i = 0; i < data.length; i++) data[i] = 255 - data[i];
  return { width, height, data };
}

function separate(file: string, out: string, label: string, dpi: number): Map<string, Raster> {
  command("gs", ["-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-sDEVICE=tiffsep", `-r${dpi}`, "-sCompression=none",
    `-sOutputFile=${join(out, `${label}-%d.tif`)}`, file], out, `${label}-separations`);
  const plates = new Map<string, Raster>();
  for (const file of readdirSync(out)) {
    const prefix = `${label}-1(`;
    if (file.startsWith(prefix) && file.endsWith(").tif")) plates.set(file.slice(prefix.length, -5), readTiff(join(out, file)));
  }
  return plates;
}

function raster(file: string, out: string, label: string, dpi: number): Raster {
  const base = join(out, label);
  command("pdftoppm", ["-singlefile", "-r", String(dpi), file, base], out, `${label}-render`);
  const ppm = readFileSync(`${base}.ppm`);
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.toString("ascii", 0, 100));
  requireCondition(header, "Poppler did not produce a binary RGB PPM");
  const width = Number(header[1]), height = Number(header[2]), data = ppm.subarray(header[0].length);
  requireCondition(data.length === width * height * 3, "Incomplete Poppler RGB render");
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = data[i * 3]; png.data[i * 4 + 1] = data[i * 3 + 1]; png.data[i * 4 + 2] = data[i * 3 + 2]; png.data[i * 4 + 3] = 255;
  }
  writeFileSync(`${base}.png`, PNG.sync.write(png));
  return { width, height, data };
}

function rasterDimensions(image: Raster, spec: PrintSpec, dpi: number): void {
  const width = (spec.trim.width + 2 * spec.bleed) * dpi / 72;
  const height = (spec.trim.height + 2 * spec.bleed) * dpi / 72;
  requireCondition(Math.abs(image.width - width) <= 1 && Math.abs(image.height - height) <= 1,
    `Rendered dimensions ${image.width}x${image.height} disagree with expected ${width.toFixed(2)}x${height.toFixed(2)} at ${dpi} DPI`);
}

function checkCoverage(plate: Raster, spec: Coverage, dpi: number, label: string): unknown {
  let total = 0;
  for (const value of plate.data) total += 255 - value;
  const actualCoverage = total / (255 * plate.data.length);
  requireCondition(actualCoverage >= spec.minCoverage && actualCoverage <= (spec.maxCoverage ?? 1),
    `${label}: ink coverage ${actualCoverage.toFixed(6)} outside expected [${spec.minCoverage}, ${spec.maxCoverage ?? 1}]. Check missing/extra ink and the correct deliverable.`);
  const samples = spec.samples.map(sample => {
    const x = Math.floor(sample.x * dpi / 72), y = Math.floor(sample.y * dpi / 72);
    requireCondition(x < plate.width && y < plate.height, `${label}: sample ${sample.x},${sample.y} is outside the render`);
    const ink = 255 - plate.data[y * plate.width + x];
    requireCondition(Math.abs(ink - sample.ink) <= sample.tolerance,
      `${label}: at ${sample.x},${sample.y} pt expected ink ${sample.ink} +/- ${sample.tolerance}, found ${ink}`);
    return { ...sample, actual: ink };
  });
  return { coverage: actualCoverage, samples };
}

async function processOnly(doc: PDFDocument, out: string): Promise<string> {
  const properties = doc.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  requireCondition(properties, "Combined PDF has no optional-content White Ink layer; cannot independently isolate process art");
  const groups = properties.lookup(PDFName.of("OCGs"), PDFArray);
  requireCondition(groups.size() === 1, "Expected exactly one optional-content layer named White Ink");
  const group = groups.lookup(0, PDFDict);
  const name = group.lookup(PDFName.of("Name"), PDFString).decodeText();
  requireCondition(name === "White Ink", `Expected White Ink layer, found '${name}'`);
  const defaults = properties.lookup(PDFName.of("D"), PDFDict);
  requireCondition(defaults.get(PDFName.of("BaseState"))?.toString() !== "/OFF", "White Ink defaults to OFF");
  const off = defaults.lookupMaybe(PDFName.of("OFF"), PDFArray);
  requireCondition(!off?.asArray().some(ref => ref.toString() === groups.get(0).toString()), "White Ink is disabled in the final PDF");
  defaults.set(PDFName.of("ON"), doc.context.obj([]));
  defaults.set(PDFName.of("OFF"), groups);
  // Set both view and print intent in this inspection copy. The original is
  // never modified and is independently RIPed with its enabled White Ink.
  group.set(PDFName.of("Usage"), doc.context.obj({ View: { ViewState: "OFF" }, Print: { PrintState: "OFF" } }));
  defaults.delete(PDFName.of("AS"));
  const file = join(out, "process-only.pdf");
  writeFileSync(file, await doc.save({ objectsPerTick: Infinity }));
  return file;
}

function compareOverprint(original: Map<string, Raster>, process: Map<string, Raster>): unknown {
  const white = original.get("White Ink")!;
  let overlap = 0, edgeDifferences = 0;
  for (const name of PROCESS) {
    const actual = original.get(name)!, expected = process.get(name);
    requireCondition(expected && actual.width === expected.width && actual.height === expected.height, `${name}: process isolation changed plate dimensions`);
    let failures = 0, edgeLosses = 0;
    for (let i = 0; i < actual.data.length; i++) {
      if (white.data[i] < 250 && expected.data[i] < 250) overlap++;
      if (actual.data[i] === expected.data[i]) continue;
      const x = i % actual.width, y = Math.floor(i / actual.width);
      let expectedLow = 255, expectedHigh = 0, actualLow = 255, actualHigh = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= actual.width || ny >= actual.height) continue;
        const at = ny * actual.width + nx;
        expectedLow = Math.min(expectedLow, expected.data[at]);
        expectedHigh = Math.max(expectedHigh, expected.data[at]);
        actualLow = Math.min(actualLow, actual.data[at]);
        actualHigh = Math.max(actualHigh, actual.data[at]);
      }
      if (expectedLow === expectedHigh) failures++;
      // A thin line has no interior pixels. Require a surviving nearby ink
      // witness in BOTH rasters, not just any edge in the process-only copy.
      else if (actual.data[i] < expectedLow || actual.data[i] > expectedHigh ||
        expected.data[i] < actualLow || expected.data[i] > actualHigh) edgeLosses++;
      else edgeDifferences++;
    }
    requireCondition(failures === 0, `${name}: White Ink changes ${failures} process-interior pixels. Check spot overprint (OP/op true, OPM 1); do not deliver knockout White Ink.`);
    requireCondition(edgeLosses === 0, `${name}: White Ink changes ${edgeLosses} process-edge pixels beyond the bidirectional one-pixel ink envelope. Thin artwork may be knocked out; check spot overprint.`);
  }
  requireCondition(overlap > 0, "No actual process/White Ink overlap to test overprint; supply artwork with a measurable overlap witness");
  const isolatedWhite = process.get("White Ink");
  requireCondition(!isolatedWhite || isolatedWhite.data.every(v => v === 255), "White Ink is still painted after hiding its layer; cannot isolate or prove overprint");
  return { overlappingProcessSamples: overlap, processInteriorDifferences: 0, processEdgeLossDifferences: 0, onePixelEdgeDifferences: edgeDifferences,
    scope: "Actual GS process interiors unchanged with White Ink enabled vs disabled; edge differences must fit a bidirectional one-pixel ink envelope and are not certified identical" };
}

async function checkBarcodes(image: Raster, specs: BarcodeSpec[], dpi: number, out: string): Promise<unknown> {
  const results = [];
  for (const [index, spec] of specs.entries()) {
    const left = Math.floor(spec.region.x * dpi / 72), top = Math.floor(spec.region.y * dpi / 72);
    const width = Math.ceil((spec.region.x + spec.region.width) * dpi / 72) - left;
    const height = Math.ceil((spec.region.y + spec.region.height) * dpi / 72) - top;
    requireCondition(left + width <= image.width && top + height <= image.height, `Barcode ${index + 1}: region exceeds actual render`);
    const crop = new PNG({ width, height });
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const source = ((top + y) * image.width + left + x) * 3, target = (y * width + x) * 4;
      crop.data[target] = image.data[source]; crop.data[target + 1] = image.data[source + 1]; crop.data[target + 2] = image.data[source + 2]; crop.data[target + 3] = 255;
    }
    writeFileSync(join(out, `barcode-${index + 1}.png`), PNG.sync.write(crop));
    const decoded = await readBarcodes({ data: new Uint8ClampedArray(crop.data.buffer, crop.data.byteOffset, crop.data.byteLength), width, height } as ImageData,
      { formats: spec.format === "UPCA" ? ["UPCA", "EAN13"] : [spec.format], tryHarder: true, tryRotate: true });
    const found = decoded.map(code => ({ format: code.format, value: code.text, rotation: (code.rotation + 360) % 360 }));
    // ZXing canonically reports UPC-A as EAN-13 on some decoder versions.
    const matching = found.filter(code => {
      const upc = spec.format === "UPCA" && (code.format === "UPCA" || code.format === "EAN13");
      const value = upc && code.value.length === 13 && code.value.startsWith("0") ? code.value.slice(1) : code.value;
      return (code.format === spec.format || upc) && value === spec.value && code.rotation === spec.rotation;
    });
    requireCondition(matching.length === 1, `Barcode ${index + 1}: expected ${spec.format} '${spec.value}' clockwise ${spec.rotation} degrees exactly once; found ${JSON.stringify(found)}. Check barcode value, rotation, quiet zone and print size; see barcode-${index + 1}.png`);
    results.push({ expected: spec, decoded: found });
  }
  return results;
}

function maskCoverage(image: Raster, blue: [number, number, number]): Raster {
  const data = Buffer.allocUnsafe(image.width * image.height);
  let invalid = 0;
  for (let i = 0; i < data.length; i++) {
    const tint = (255 - image.data[i * 3]) / (255 - blue[0]);
    for (let channel = 0; channel < 3; channel++) {
      const expected = 255 - tint * (255 - blue[channel]);
      if (Math.abs(image.data[i * 3 + channel] - expected) > 3) { invalid++; break; }
    }
    if (tint < -0.012 || tint > 1.012) invalid++;
    data[i] = Math.round(255 * (1 - Math.max(0, Math.min(1, tint))));
  }
  requireCondition(invalid === 0, `Mask has ${invalid} pixels outside blue/white tints for RGB [${blue.join(",")}]. Supply the separate Captiva mask PDF and declare mask.blue for a different approved mask color.`);
  return { width: image.width, height: image.height, data };
}

export async function verifyPrint(options: VerifyOptions): Promise<PrintReport> {
  const out = resolve(options.out), mode = options.input.combined ? "combined" : "pair";
  mkdirSync(out, { recursive: true });
  requireCondition(readdirSync(out).length === 0, `Evidence directory must be empty: ${out}`);
  const spec = parsePrintSpec(options.spec, mode);
  const dpi = options.dpi ?? 300, plateDpi = options.plateDpi ?? 150;
  for (const value of [dpi, plateDpi]) requireCondition(Number.isInteger(value) && value >= 72 && value <= 600, "DPI must be an integer from 72 through 600");
  const report: PrintReport = { ok: false, mode, inputs: [], spec, dpi, plateDpi, checks: [], limitations: [
    "Checks only the supplied trim/bleed, live-font embedding, required ink coverage/samples and listed barcode regions. Geometry is not proof of artwork extending into bleed.",
    "No approved artwork reference is read by this command. Embedded fonts do not prove the intended typeface, text content, positioning or typography; use the separate approved-reference comparison gate.",
    "Not PDF/X certification, color/profile approval, stock/metallic simulation, spelling review or a guarantee of physical press/scanner performance.",
    spec.barcodes.length ? "Barcode values and clockwise rotations are decoded from Poppler process-art crops; unlisted codes are not audited." : "Barcode checks NOT REQUESTED (explicit empty barcodes array).",
    mode === "pair" ? "Separate blue/white mask validated against its supplied coverage/samples; no combined spot or overprint claim for an art/mask pair." : "Overprint proof is limited to actual rendered process/White Ink overlap and process interiors at the reported plate DPI.",
  ] };
  async function check<T>(name: string, action: () => T | Promise<T>): Promise<T | undefined> {
    try {
      const detail = await action();
      report.checks.push({ name, ok: true, detail });
      return detail;
    } catch (error) {
      report.checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
  try {
    const tools = await check("dependencies", () => {
      for (const bin of ["pdfinfo", "pdffonts", "pdftoppm", "gs"]) command(bin, bin === "gs" ? ["--version"] : ["-v"], out, `tool-${bin}`);
      return "Poppler and Ghostscript available; ZXing is loaded even when no codes were requested";
    });
    if (!tools) return report;
    // Fail rather than silently passing a missing ZXing installation/WASM.
    await check("ZXing dependency", async () => {
      const require = createRequire(import.meta.url);
      const wasm = await openAsBlob(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
      await prepareZXingModule({ overrides: { wasmBinary: await wasm.arrayBuffer() }, fireImmediately: true });
      return "Local ZXing WASM initialized";
    });
    const files = mode === "combined" ? [["combined", options.input.combined!]] : [["art", options.input.art!], ["mask", options.input.mask!]];
    const documents = new Map<string, PDFDocument>();
    for (const [label, input] of files) {
      const file = resolve(input);
      const doc = await check(`${label}: parse emitted PDF`, async () => {
        const bytes = readFileSync(file);
        report.inputs.push({ path: file, sha256: createHash("sha256").update(bytes).digest("hex") });
        requireCondition(bytes.subarray(0, 5).toString() === "%PDF-" && /%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1")), "Malformed/truncated PDF header or EOF marker");
        const info = command("pdfinfo", ["-box", file], out, `${label}-info`);
        requireCondition(/^Encrypted:\s+no\s*$/m.test(info), "Encrypted PDF cannot be independently validated for delivery");
        const parsed = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
        return parsed;
      });
      // Keep report JSON serializable; the parse check records no generator state.
      if (doc) {
        report.checks[report.checks.length - 1].detail = "PDF parsed by Poppler and pdf-lib without repair diagnostics";
        documents.set(label, doc);
        await check(`${label}: trim/bleed/page geometry`, () => geometry(doc, spec));
        await check(`${label}: embedded fonts`, () => fonts(file, out, label));
      }
    }
    const label = mode === "combined" ? "combined" : "art";
    const doc = documents.get(label);
    if (!doc) return report;
    const original = mode === "combined" ? options.input.combined! : options.input.art!;
    const plates = await check("actual press plates", () => {
      const actual = separate(resolve(original), out, "press", plateDpi);
      const names = [...PROCESS, ...(mode === "combined" ? ["White Ink"] : [])];
      requireCondition([...actual.keys()].sort().join("|") === names.sort().join("|"), `Expected actual plates ${names.join(", ")}; found ${[...actual.keys()].join(", ") || "none"}`);
      for (const plate of actual.values()) rasterDimensions(plate, spec, plateDpi);
      return actual;
    });
    if (plates) {
      report.checks[report.checks.length - 1].detail = [...plates.keys()];
      for (const expected of spec.plates) await check(`ink: ${expected.name}`, () => checkCoverage(plates.get(expected.name)!, expected, plateDpi, expected.name));
      for (const name of PROCESS) {
        if (spec.plates.some(expected => expected.name === name)) continue;
        await check(`ink: ${name} (unlisted)`, () => checkCoverage(plates.get(name)!, { minCoverage: 0, maxCoverage: 0, samples: [] }, plateDpi, name));
      }
    }
    let processFile: string | undefined = resolve(original);
    if (mode === "combined") {
      processFile = await check("isolate emitted process art", () => processOnly(doc, out));
      if (processFile && plates) await check("White Ink overprint on actual plates", () => compareOverprint(plates, separate(processFile!, out, "process", plateDpi)));
    }
    if (processFile) {
      const image = await check("Poppler process-art render", () => {
        const image = raster(processFile!, out, "process-art", dpi);
        rasterDimensions(image, spec, dpi);
        return image;
      });
      if (image) {
        report.checks[report.checks.length - 1].detail = { width: image.width, height: image.height, file: "process-art.png" };
        if (spec.barcodes.length) await check("expected barcode decoding", () => checkBarcodes(image, spec.barcodes, dpi, out));
      }
    }
    if (mode === "pair" && documents.has("mask")) await check("separate mask render and expected ink", () => {
      const image = raster(resolve(options.input.mask!), out, "mask", plateDpi);
      rasterDimensions(image, spec, plateDpi);
      return checkCoverage(maskCoverage(image, spec.mask!.blue), spec.mask!, plateDpi, "Mask");
    });
    return report;
  } finally {
    report.ok = report.checks.length > 0 && report.checks.every(check => check.ok);
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  }
}
