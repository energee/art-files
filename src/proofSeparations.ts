import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, type PDFObject, type PDFRef } from "pdf-lib";
import { JpegImage } from "pdfjs-dist/image_decoders/pdf.image_decoders.mjs";

import { PROCESS_INKS, type ProcessInk } from "./artworkComparison";
type InkSpace = "cmyk" | "gray" | "white";
export type SeparationSource = { bytes: Uint8Array } | { unavailable: "rgb" | "unsupported" };
class Unavailable extends Error {
  constructor(readonly reason: "rgb" | "unsupported") { super(reason); }
}
const name = PDFName.of;
function unsupported(): never { throw new Unavailable("unsupported"); }

/** PDF tokens, not a regex over serialized drawing commands: strings, comments,
 * hex strings and names must never be mistaken for color operators. */
function tokens(source: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i])) { i++; continue; }
    if (source[i] === "%") { while (i < source.length && !/[\r\n]/.test(source[i])) i++; continue; }
    const start = i++;
    if (source[start] === "(") {
      let depth = 1;
      while (i < source.length && depth) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "(") depth++;
        if (source[i] === ")") depth--;
        i++;
      }
      if (depth) unsupported();
    } else if (source[start] === "<" && source[i] !== "<") {
      while (i < source.length && source[i] !== ">") i++;
      if (i === source.length) unsupported();
      i++;
    } else if ((source[start] === "<" || source[start] === ">") && source[i] === source[start]) i++;
    else if (!/[\[\]{}]/.test(source[start])) {
      while (i < source.length && !/[\s()[\]{}<>/%]/.test(source[i])) i++;
    }
    out.push(source.slice(start, i));
  }
  return out;
}

/** Derive one monochrome plate from original PDF ink values. Geometry, text,
 * clipping, image masks, normal alpha and isolated normal groups stay in PDF
 * form for PDF.js to rasterize at the requested resolution. Unsupported press
 * semantics fail closed; RGB is never inverted into pretend process plates.
 * Only the in-memory copy is rewritten. */
export async function separateProof(bytes: Uint8Array, ink: ProcessInk): Promise<SeparationSource> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const channel = PROCESS_INKS.indexOf(ink);
    let foundCmyk = false;
    let sampleBudget = 0;
    const visited = new Set<PDFObject>();
    const resolve = (value: PDFObject | undefined) => value && doc.context.lookup(value);
    const numeric = (dict: PDFDict, key: string) => dict.lookupMaybe(name(key), PDFNumber)?.asNumber();
    function decoded(stream: PDFRawStream, limit: number) {
      const filter = resolve(stream.dict.get(name("Filter")));
      if (filter && filter !== name("FlateDecode")) unsupported();
      const params = stream.dict.lookupMaybe(name("DecodeParms"), PDFDict);
      if (params && (numeric(params, "Predictor") ?? 1) > 1) unsupported();
      const data = decodePDFRawStream(stream).getBytes(limit + 1);
      if (data.length > limit) unsupported();
      return data;
    }
    function space(value: PDFObject | undefined): InkSpace {
      const object = resolve(value);
      if (object === name("DeviceCMYK")) return "cmyk";
      if (object === name("DeviceGray")) return "gray";
      if (object === name("DeviceRGB") || object === name("CalRGB")) throw new Unavailable("rgb");
      if (object instanceof PDFArray) {
        const kind = object.lookup(0);
        if (kind === name("ICCBased")) {
          const profile = object.lookup(1);
          if (profile instanceof PDFRawStream && numeric(profile.dict, "N") === 4) return "cmyk";
          throw new Unavailable("rgb");
        }
        if (kind === name("Separation") && object.lookup(1) === name("White Ink")) return "white";
      }
      return unsupported();
    }
    const seenImages = new Set<PDFRawStream>();
    function image(ref: PDFRef, stream: PDFRawStream) {
      if (seenImages.has(stream)) return;
      seenImages.add(stream);
      const dict = stream.dict;
      const kind = space(dict.get(name("ColorSpace")));
      if (kind === "white") return;
      if (dict.has(name("Mask"))) unsupported();
      const mask = resolve(dict.get(name("SMask")));
      if (mask instanceof PDFRawStream && mask.dict.has(name("Matte"))) unsupported();
      if (kind === "gray" && channel === 3) return;
      if (kind === "cmyk") foundCmyk = true;
      const width = numeric(dict, "Width") ?? 0, height = numeric(dict, "Height") ?? 0;
      const pixels = width * height;
      const components = kind === "cmyk" ? 4 : 1;
      sampleBudget += pixels * components;
      if (!Number.isSafeInteger(pixels) || pixels <= 0 || sampleBudget > 128 * 1024 * 1024 || numeric(dict, "BitsPerComponent") !== 8) unsupported();
      const filter = resolve(dict.get(name("Filter")));
      let samples: Uint8Array | Uint8ClampedArray;
      if (filter === name("DCTDecode")) {
        const params = dict.lookupMaybe(name("DecodeParms"), PDFDict);
        const jpeg = new JpegImage({ colorTransform: params && numeric(params, "ColorTransform") });
        jpeg.parse(stream.contents);
        if (jpeg.numComponents !== components || jpeg.width !== width || jpeg.height !== height) unsupported();
        samples = jpeg.getData({ width, height, isSourcePDF: true });
      } else samples = decoded(stream, pixels * components);
      if (samples.length !== pixels * components) unsupported();
      const decode = dict.lookupMaybe(name("Decode"), PDFArray);
      const low = decode ? (decode.lookup((kind === "cmyk" ? channel : 0) * 2, PDFNumber)).asNumber() : 0;
      const high = decode ? (decode.lookup((kind === "cmyk" ? channel : 0) * 2 + 1, PDFNumber)).asNumber() : 1;
      if (![low, high].every(Number.isFinite)) unsupported();
      const gray = new Uint8Array(pixels);
      if (kind === "gray") gray.fill(255);
      else for (let p = 0; p < pixels; p++) gray[p] = Math.round(255 * (1 - Math.max(0, Math.min(1, low + samples[p * 4 + channel] / 255 * (high - low)))));
      const replacement = dict.clone(doc.context);
      for (const key of ["Filter", "DecodeParms", "Decode", "Length"]) replacement.delete(name(key));
      replacement.set(name("ColorSpace"), name("DeviceGray"));
      doc.context.assign(ref, doc.context.flateStream(gray, Object.fromEntries(replacement.entries().map(([key, value]) => [key.decodeText(), value]))));
    }
    function resources(resources: PDFDict) {
      const states = resources.lookupMaybe(name("ExtGState"), PDFDict);
      if (states) for (const [key, value] of states.entries()) {
        // Captiva's only process overprint state is the hidden White Ink pass.
        if (key === name("GSW")) continue;
        const state = resolve(value);
        if (!(state instanceof PDFDict)) unsupported();
        const blend = resolve(state.get(name("BM")));
        if (blend && blend !== name("Normal") && blend !== name("Compatible")) unsupported();
        if (state.get(name("SMask")) && state.get(name("SMask")) !== name("None")) unsupported();
        if (state.lookupMaybe(name("OP"), PDFBool)?.asBoolean() || state.lookupMaybe(name("op"), PDFBool)?.asBoolean()) unsupported();
      }
      const fonts = resources.lookupMaybe(name("Font"), PDFDict);
      if (fonts) for (const [, value] of fonts.entries()) {
        const font = resolve(value);
        if (font instanceof PDFDict && font.get(name("Subtype")) === name("Type3")) unsupported();
      }
      const objects = resources.lookupMaybe(name("XObject"), PDFDict);
      if (objects) for (const [, value] of objects.entries()) {
        const object = resolve(value);
        if (!(object instanceof PDFRawStream)) unsupported();
        if (object.dict.get(name("Subtype")) === name("Image")) image(value as PDFRef, object);
        else if (object.dict.get(name("Subtype")) === name("Form")) content(value as PDFRef, object, object.dict.lookupMaybe(name("Resources"), PDFDict) ?? resources);
        else unsupported();
      }
    }
    function content(ref: PDFRef, stream: PDFRawStream, res: PDFDict) {
      if (visited.has(stream)) return;
      visited.add(stream);
      const group = stream.dict.lookupMaybe(name("Group"), PDFDict);
      if (group) {
        if (group.get(name("S")) !== name("Transparency") || !group.lookupMaybe(name("I"), PDFBool)?.asBoolean()
          || group.lookupMaybe(name("K"), PDFBool)?.asBoolean()) unsupported();
        if (group.has(name("CS"))) { space(group.get(name("CS"))); group.set(name("CS"), name("DeviceGray")); }
      }
      resources(res);
      const data = decoded(stream, 32 * 1024 * 1024);
      const chunks: string[] = [];
      for (let offset = 0; offset < data.length; offset += 8192)
        chunks.push(String.fromCharCode(...data.subarray(offset, offset + 8192)));
      const source = chunks.join("");
      const input = tokens(source);
      const output: string[] = [];
      let operands: string[] = [], whiteDepth = 0;
      const spaces = res.lookupMaybe(name("ColorSpace"), PDFDict);
      const properties = res.lookupMaybe(name("Properties"), PDFDict);
      const ocw = properties && resolve(properties.get(name("OCW")));
      const whiteGroup = ocw instanceof PDFDict && ocw.get(name("Name"))?.toString() === "(White Ink)";
      let fill: InkSpace = "gray", stroke: InkSpace = "gray";
      const stack: [InkSpace, InkSpace][] = [];
      for (const token of input) {
        if (!/^[A-Za-z*'"]+$/.test(token)) { operands.push(token); continue; }
        if (whiteGroup && token === "BDC" && operands[0] === "/OC" && operands[1] === "/OCW") { whiteDepth = 1; operands = []; continue; }
        if (whiteDepth) { if (token === "BDC" || token === "BMC") whiteDepth++; if (token === "EMC") whiteDepth--; operands = []; continue; }
        let op = token;
        if (token === "q") stack.push([fill, stroke]);
        if (token === "Q") [fill, stroke] = stack.pop() ?? ["gray", "gray"];
        if (token === "rg" || token === "RG") throw new Unavailable("rgb");
        if (["BI", "sh", "gs"].includes(token) && (token !== "gs" || operands[0] === "/GSW")) unsupported();
        if (token === "cs" || token === "CS") {
          const selected = operands[0]?.slice(1);
          const kind = space(selected?.startsWith("Device") ? name(selected) : spaces?.get(name(selected ?? "")));
          if (kind === "white") unsupported();
          if (kind === "cmyk") foundCmyk = true;
          if (token === "cs") fill = kind; else stroke = kind;
          // Selecting a color space resets its color to the initial value.
          // Keep that state for following sc[n], then express its initial ink.
          const initialBlack = kind === "gray" || selected === "DeviceCMYK";
          output.push(channel === 3 && initialBlack ? "0" : "1", token === "cs" ? "g" : "G");
          operands = [];
          continue;
        }
        if (token === "k" || token === "K" || ["sc", "scn", "SC", "SCN"].includes(token)) {
          const upper = token === token.toUpperCase();
          const kind = token === "k" || token === "K" ? "cmyk" : upper ? stroke : fill;
          if (token === "k") fill = "cmyk";
          if (token === "K") stroke = "cmyk";
          if (kind === "cmyk") {
            foundCmyk = true;
            if (operands.length !== 4) unsupported();
            const value = Number(operands[channel]);
            if (!Number.isFinite(value) || value < 0 || value > 1) unsupported();
            operands = [String(1 - value)];
          } else if (operands.length !== 1) unsupported();
          else if (channel !== 3) operands = ["1"];
          op = upper ? "G" : "g";
        } else if (token === "g" || token === "G") {
          if (token === "g") fill = "gray"; else stroke = "gray";
          if (channel !== 3) operands = ["1"];
        }
        output.push(...operands, op);
        operands = [];
      }
      if (whiteDepth || operands.length) unsupported();
      const replacement = stream.dict.clone(doc.context);
      for (const key of ["Filter", "DecodeParms", "Length"]) replacement.delete(name(key));
      // Latin-1 is required: embedded literal text strings are bytes, not UTF-8.
      const text = output.join("\n");
      const encoded = Uint8Array.from(text, c => c.charCodeAt(0));
      doc.context.assign(ref, doc.context.flateStream(encoded, Object.fromEntries(replacement.entries().map(([key, value]) => [key.decodeText(), value]))));
    }
    for (const page of doc.getPages()) {
      const res = page.node.Resources();
      if (!res) unsupported();
      const entries = page.node.Contents();
      if (entries instanceof PDFArray) {
        const refs = entries.asArray();
        if (refs.length === 1) {
          const stream = resolve(refs[0]);
          if (!(stream instanceof PDFRawStream)) unsupported();
          content(refs[0] as PDFRef, stream, res);
        } else {
          // Content arrays are one graphics-state program, not independent
          // streams. In particular cs/sc and q/Q may cross stream boundaries.
          let total = 0;
          const chunks = refs.map(ref => {
            const stream = resolve(ref);
            if (!(stream instanceof PDFRawStream)) unsupported();
            const chunk = decoded(stream, 32 * 1024 * 1024 - total);
            total += chunk.length + 1;
            if (total > 32 * 1024 * 1024) unsupported();
            return chunk;
          });
          const joined = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; joined[offset++] = 10; }
          const stream = doc.context.stream(joined);
          const ref = doc.context.register(stream);
          page.node.set(name("Contents"), doc.context.obj([ref]));
          content(ref, stream, res);
        }
      }
      else if (entries instanceof PDFRawStream) content(page.node.get(name("Contents")) as PDFRef, entries, res);
      const group = page.node.lookupMaybe(name("Group"), PDFDict);
      if (group) {
        if (!group.lookupMaybe(name("I"), PDFBool)?.asBoolean() || group.lookupMaybe(name("K"), PDFBool)?.asBoolean()) unsupported();
        if (group.has(name("CS"))) { space(group.get(name("CS"))); group.set(name("CS"), name("DeviceGray")); }
      }
      if (channel !== 3) {
        const initial = doc.context.register(doc.context.flateStream("1 g 1 G\\n"));
        const contents = page.node.Contents();
        page.node.set(name("Contents"), doc.context.obj([initial, ...(contents instanceof PDFArray ? contents.asArray() : [page.node.get(name("Contents"))!])]));
      }
    }
    if (!foundCmyk) return { unavailable: "rgb" };
    return { bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }) };
  } catch (error) {
    if (error instanceof Unavailable) return { unavailable: error.reason };
    throw error;
  }
}
