import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString } from 'pdf-lib';

/** Independently inspect the bytes written by the installed application. */
export function archiveDocument(bytes, kind) {
  assert(['label', 'master'].includes(kind), 'Unknown document kind');
  const entry = unzipSync(bytes)[`${kind}.json`];
  assert(entry, `Missing ${kind}.json`);
  const document = JSON.parse(strFromU8(entry));
  assert(document.formatVersion === 3 || (kind === 'label' && document.formatVersion === 4), 'Expected a current-format document');
  if (document.formatVersion === 4) {
    const approval = document.approval;
    const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    assert(approval && Number.isSafeInteger(approval.approvedAt) && approval.approvedAt > 0 && approval.approvedAt <= 8.64e15
      && digest(approval.artwork) && Number.isFinite(approval.dpi) && approval.dpi > 0
      && Number.isFinite(approval.bleedIn) && approval.bleedIn >= 0
      && typeof approval.cmyk === 'boolean' && typeof approval.pair === 'boolean'
      && (approval.profile === undefined || (approval.cmyk && digest(approval.profile))), 'Expected an intact artwork approval');
  }
  return document;
}

export function valueText(value) {
  return Array.isArray(value) ? value.map(line => line.text).join('\n') : value;
}

function decoded(stream) {
  assert(stream instanceof PDFRawStream, 'Expected a PDF stream');
  return new TextDecoder().decode(decodePDFRawStream(stream).decode());
}

/** Decode actual page glyphs, not title/metadata or a fresh render of the model. */
export function printedText(doc) {
  const page = doc.getPage(0);
  const fonts = page.node.Resources().lookup(PDFName.of('Font'), PDFDict);
  const maps = new Map();
  for (const [name, ref] of fonts.entries()) {
    const font = doc.context.lookup(ref, PDFDict);
    const cmap = decoded(font.lookup(PDFName.of('ToUnicode')));
    maps.set(name.decodeText(), new Map([...cmap.matchAll(/^<([\da-f]+)>\s+<([\da-f]+)>$/gim)]
      .map(([, glyph, unicode]) => [glyph.toUpperCase(), Buffer.from(unicode, 'hex').swap16().toString('utf16le')])));
  }
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  let selected;
  let text = '';
  for (const ref of streams) {
    for (const match of decoded(doc.context.lookup(ref)).matchAll(/\/([^\s]+)\s+[\d.]+\s+Tf|<([\da-f]+)>\s*Tj/gi)) {
      if (match[1]) selected = maps.get(match[1]);
      else for (const glyph of match[2].match(/.{4}/g) ?? []) text += selected?.get(glyph.toUpperCase()) ?? '';
    }
  }
  return text;
}

export async function verifyExport(bytes, expectedText, bleedIn = 0.0635) {
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1, 'Expected one print page');
  const page = doc.getPage(0);
  const media = page.getMediaBox();
  const trim = page.getTrimBox();
  const bleed = page.getBleedBox();
  const close = (actual, expected) => assert(Math.abs(actual - expected) < 0.02, `Expected ${expected}pt, got ${actual}pt`);
  close(media.width, (8 + 2 * bleedIn) * 72);
  close(media.height, (5 + 2 * bleedIn) * 72);
  close(trim.x, bleedIn * 72);
  close(trim.y, bleedIn * 72);
  close(trim.width, 8 * 72);
  close(trim.height, 5 * 72);
  assert.deepEqual(bleed, media, 'Bleed box must cover the delivery page');
  const text = printedText(doc);
  for (const expected of expectedText) assert(text.includes(expected), `Printed page is missing: ${expected}`);
  const properties = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
  const plates = properties.lookup(PDFName.of('OCGs'), PDFArray).asArray().map(ref =>
    doc.context.lookup(ref, PDFDict).lookup(PDFName.of('Name'), PDFString).decodeText());
  assert(plates.includes('White Ink'), 'Missing White Ink layer');
  const resources = page.node.Resources();
  const spot = resources.lookup(PDFName.of('ColorSpace'), PDFDict).lookup(PDFName.of('CSW'), PDFArray);
  assert.equal(spot.lookup(0, PDFName).decodeText(), 'Separation');
  assert.equal(spot.lookup(1, PDFName).decodeText(), 'White Ink');
  const state = resources.lookup(PDFName.of('ExtGState'), PDFDict).lookup(PDFName.of('GSW'), PDFDict);
  assert(state.lookup(PDFName.of('OP'), PDFBool).asBoolean(), 'White Ink stroke overprint is off');
  assert(state.lookup(PDFName.of('op'), PDFBool).asBoolean(), 'White Ink fill overprint is off');
  return { pages: 1, media, trim, bleed, text, plates };
}
