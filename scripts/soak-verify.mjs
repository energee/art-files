import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { PNG } from 'pngjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Match PDF image samples, not PNG compression, metadata, or a pinned golden hash.
function sourceRaster(bytes, mask) {
  const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const hash = createHash('sha256');
  const channels = mask ? 1 : 3;
  const row = Buffer.allocUnsafe(png.width * channels);
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const offset = (y * png.width + x) * 4;
      if (png.data[offset + 3] !== 255) throw new Error('Soak fixture must have opaque art and mask pixels');
      if (mask) row[x] = 255 - png.data[offset];
      else {
        row[x * 3] = png.data[offset];
        row[x * 3 + 1] = png.data[offset + 1];
        row[x * 3 + 2] = png.data[offset + 2];
      }
    }
    hash.update(row);
  }
  return { width: png.width, height: png.height, sha256: hash.digest('hex') };
}

export function soakFixtureExpectation(bytes, doc) {
  const entries = unzipSync(bytes);
  const label = JSON.parse(strFromU8(entries['label.json']));
  if (label.values.name !== `Soak ${doc}`) throw new Error(`Fixture ${doc} has unexpected name: ${label.values.name}`);
  return {
    doc, title: `${label.values.name} label`,
    art: sourceRaster(entries['texture/art.png'], false),
    mask: sourceRaster(entries['mask/mask.png'], true),
  };
}

export function assertActiveSoakTab(tabs, doc) {
  const selected = tabs.filter((tab) => tab.selected === 'true');
  if (selected.length !== 1 || selected[0].text.trim() !== `soak-${doc}`) {
    throw new Error(`Expected active fixture tab soak-${doc}; tabs: ${JSON.stringify(tabs)}`);
  }
}

function whiteInkSpace(pdf, space) {
  const value = pdf.context.lookup(space);
  return value instanceof PDFArray
    && value.lookup(0, PDFName).decodeText() === 'Separation'
    && value.lookup(1, PDFName).decodeText() === 'White Ink';
}

function contentText(pdf, page) {
  const contents = page.node.Contents();
  if (!contents) throw new Error('Page has no print content');
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  return refs.map((ref) => {
    const stream = pdf.context.lookup(ref, PDFRawStream);
    const bytes = decodePDFRawStream(stream).decode();
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  }).join('\n');
}

function verifyRaster(pdf, resources, operations, expected, mask) {
  const role = mask ? 'White Ink mask' : 'RGB artwork';
  const xobjects = resources.lookup(PDFName.of('XObject'), PDFDict);
  const names = new Set([...operations.matchAll(/\/([^\s/]+)\s+Do\b/g)].map((match) => match[1]));
  const candidates = [];
  for (const name of names) {
    const image = xobjects.lookup(PDFName.of(name));
    if (!(image instanceof PDFRawStream) || image.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const space = image.dict.get(PDFName.of('ColorSpace'));
    const correctSpace = mask ? whiteInkSpace(pdf, space) : pdf.context.lookup(space) === PDFName.of('DeviceRGB');
    if (correctSpace && image.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber() === expected.width
      && image.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber() === expected.height) candidates.push(image);
  }
  if (candidates.length !== 1) throw new Error(`Expected one painted ${expected.width}×${expected.height} ${role} image; found ${candidates.length}`);
  const image = candidates[0];
  if (image.dict.lookup(PDFName.of('BitsPerComponent'), PDFNumber).asNumber() !== 8
    || image.dict.has(PDFName.of('Decode')) || image.dict.has(PDFName.of('SMask'))
    || image.dict.has(PDFName.of('Mask'))) throw new Error(`Unexpected ${role} sample encoding or transparency`);
  const samples = decodePDFRawStream(image).decode();
  const sha256 = digest(samples);
  if (samples.length !== expected.width * expected.height * (mask ? 1 : 3) || sha256 !== expected.sha256) {
    throw new Error(`${role} pixels differ from fixture: expected ${expected.sha256}, got ${sha256} (${samples.length} sample bytes)`);
  }
  return expected;
}

export async function verifySoakPdf(data, fixture, baseline) {
  const inspection = { sha256: digest(data), bytes: data.length };
  try {
    if (!data.subarray(0, 5).equals(Buffer.from('%PDF-')) || !data.subarray(-1024).includes(Buffer.from('%%EOF'))) {
      throw new Error('Incomplete PDF download (missing header or EOF)');
    }
    const pdf = await PDFDocument.load(data, { updateMetadata: false, throwOnInvalidObject: true });
    inspection.title = pdf.getTitle();
    inspection.pages = pdf.getPageCount();
    if (inspection.title !== fixture.title) throw new Error(`Wrong PDF title: expected ${JSON.stringify(fixture.title)}, got ${JSON.stringify(inspection.title)}`);
    if (inspection.pages !== 1) throw new Error(`Expected a single print page; got ${inspection.pages}`);
    const page = pdf.getPage(0);
    const resources = page.node.Resources();
    if (!resources) throw new Error('Page has no print resources');
    const spaces = resources.lookup(PDFName.of('ColorSpace'), PDFDict);
    if (!whiteInkSpace(pdf, spaces.get(PDFName.of('CSW')))) throw new Error('Missing White Ink Separation');
    const operations = contentText(pdf, page);
    const marker = operations.indexOf('/OC /OCW BDC');
    if (marker < 0) throw new Error('Missing painted White Ink pass');
    inspection.art = verifyRaster(pdf, resources, operations.slice(0, marker), fixture.art, false);
    inspection.mask = verifyRaster(pdf, resources, operations.slice(marker), fixture.mask, true);
    if (baseline && inspection.sha256 !== baseline.sha256) {
      throw new Error(`Per-document output drift: baseline ${baseline.file} (cycle ${baseline.cycle}, ${baseline.sha256}), got ${inspection.sha256}`);
    }
    return inspection;
  } catch (cause) {
    throw Object.assign(new Error(`Fixture soak-${fixture.doc} PDF verification failed: ${cause.message}`, { cause }), { inspection });
  }
}
