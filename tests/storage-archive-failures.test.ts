import { strToU8, Zip, ZipPassThrough, zipSync } from "fflate";
import { expect, it } from "vitest";
import { unpackArchive } from "@/labelfile";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "@/model/files";
import { lolevMaster } from "./fixtures/lolevMaster";

const damaged = "Archive is damaged or incomplete. Open a known-good copy or restore a backup.";
const artwork = { name: "artwork.png", bytes: new Uint8Array([17, 31, 43, 61, 79, 97]) };

function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const footer = bytes.length - 22;
  let at = view.getUint32(footer + 16, true);
  const entries = new Map<string, { central: number; payload: number }>();
  for (let i = 0; i < view.getUint16(footer + 10, true); i++) {
    const nameSize = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameSize));
    const local = view.getUint32(at + 42, true);
    entries.set(name, { central: at, payload: local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true) });
    at += 46 + nameSize + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return { view, footer, entries };
}

it.each(["label", "master"] as const)("refuses changed stored artwork in a %s even when its document JSON is intact", (kind) => {
  const bytes = kind === "label"
    ? packLabel({ formatVersion: 3, masterId: "lolev", values: {}, enabledVariants: [] }, { texture: artwork })
    : packMaster(lolevMaster(), { texture: artwork });
  const open = kind === "label" ? unpackLabel : unpackMaster;
  expect(open(bytes).assets.texture).toEqual(artwork);
  bytes[directory(bytes).entries.get("texture/artwork.png")!.payload + 2] ^= 1;
  expect(() => open(bytes)).toThrow(damaged);
});

it("refuses checksum-corrupt metadata even when the changed JSON remains valid", () => {
  const json = strToU8('{"formatVersion":3,"masterId":"lolev","values":{"name":"Alpha"},"enabledVariants":[]}');
  const bytes = zipSync({ "label.json": [json, { level: 0 }] });
  const at = directory(bytes).entries.get("label.json")!.payload;
  const index = new TextDecoder().decode(json).indexOf("Alpha");
  bytes[at + index] = "O".charCodeAt(0);
  expect(JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + json.length))).values.name).toBe("Olpha");
  expect(() => unpackLabel(bytes)).toThrow(damaged);
});

it("refuses a complete-looking project whose directory or footer was interrupted", () => {
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", values: {}, enabledVariants: [] }, { texture: artwork });
  const { view, footer } = directory(bytes);
  const central = view.getUint32(footer + 16, true);
  expect(unpackLabel(bytes).assets.texture).toEqual(artwork);
  expect(() => unpackLabel(bytes.subarray(0, central))).toThrow(damaged);
  expect(() => unpackLabel(bytes.subarray(0, footer))).toThrow(damaged);
});

it("rejects a forged directory that omits an otherwise readable project entry", () => {
  const bytes = zipSync({ "label.json": strToU8("{}"), "texture/artwork.png": [artwork.bytes, { level: 0 }] });
  const { view, footer } = directory(bytes);
  view.setUint16(footer + 8, 0, true);
  view.setUint16(footer + 10, 0, true);
  expect(() => unpackArchive(bytes)).toThrow(damaged);
});

it("rejects conflicting local and directory names instead of silently losing the artwork", () => {
  const bytes = zipSync({ "label.json": strToU8("{}"), "texture/artwork.png": [artwork.bytes, { level: 0 }] });
  const { entries } = directory(bytes);
  bytes[entries.get("texture/artwork.png")!.central + 46] = "m".charCodeAt(0);
  expect(() => unpackArchive(bytes)).toThrow(damaged);
});

it("rejects duplicate document entries instead of accepting whichever one was last", () => {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, bytes) => { if (error) throw error; chunks.push(bytes); });
  for (const name of ["First", "Second"]) {
    const entry = new ZipPassThrough("label.json");
    zip.add(entry);
    entry.push(strToU8(JSON.stringify({ formatVersion: 3, masterId: "lolev", values: { name } })), true);
  }
  zip.end();
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  expect(() => unpackLabel(bytes)).toThrow(damaged);
});

it("keeps streamed data-descriptor archives and non-ASCII artwork names readable", () => {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, bytes) => { if (error) throw error; chunks.push(bytes); });
  for (const [name, bytes] of [["label.json", strToU8("{}")], ["texture/étiquette.png", artwork.bytes]] as const) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(bytes, true);
  }
  zip.end();
  const archive = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { archive.set(chunk, at); at += chunk.length; }
  expect(unpackArchive(archive)["texture/étiquette.png"]).toEqual(artwork.bytes);
});

it("reads a ZIP64 directory without weakening checksum validation", () => {
  const ordinary = zipSync({ "label.json": strToU8("{}"), "texture/artwork.png": [artwork.bytes, { level: 0 }] });
  const { footer, view } = directory(ordinary);
  const bytes = new Uint8Array(ordinary.length + 76);
  bytes.set(ordinary.subarray(0, footer));
  bytes.set(ordinary.subarray(footer), footer + 76);
  const wide = new DataView(bytes.buffer);
  wide.setUint32(footer, 0x06064b50, true);
  wide.setUint32(footer + 4, 44, true);
  wide.setUint16(footer + 12, 45, true);
  wide.setUint16(footer + 14, 45, true);
  wide.setUint32(footer + 24, 2, true);
  wide.setUint32(footer + 32, 2, true);
  wide.setUint32(footer + 40, view.getUint32(footer + 12, true), true);
  wide.setUint32(footer + 48, view.getUint32(footer + 16, true), true);
  wide.setUint32(footer + 56, 0x07064b50, true);
  wide.setUint32(footer + 64, footer, true);
  wide.setUint32(footer + 72, 1, true);
  wide.setUint16(footer + 76 + 8, 0xffff, true);
  wide.setUint16(footer + 76 + 10, 0xffff, true);
  wide.setUint32(footer + 76 + 12, 0xffffffff, true);
  wide.setUint32(footer + 76 + 16, 0xffffffff, true);
  expect(unpackArchive(bytes)["texture/artwork.png"]).toEqual(artwork.bytes);
  bytes[directory(ordinary).entries.get("texture/artwork.png")!.payload] ^= 1;
  expect(() => unpackArchive(bytes)).toThrow(damaged);
});
