import { expect } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

export function run(bin: string, args: string[]) {
  const result = spawnSync(bin, args, { encoding: "utf8", timeout: 20_000 });
  if (result.error) throw result.error;
  expect(result.status, result.stderr + result.stdout).toBe(0);
}

export interface GrayPlate { width: number; height: number; data: Buffer }

// Ghostscript's uncompressed, one-channel 8-bit TIFF output. Read its IFD
// rather than adding an image-codec dependency solely for these separations.
function grayTiff(path: string): GrayPlate {
  const bytes = readFileSync(path);
  const le = bytes.toString("ascii", 0, 2) === "II";
  const u16 = (at: number) => le ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  const u32 = (at: number) => le ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  expect(u16(2)).toBe(42);
  const ifd = u32(4), tags = new Map<number, number[]>();
  for (let i = 0; i < u16(ifd); i++) {
    const at = ifd + 2 + 12 * i, type = u16(at + 2), count = u32(at + 4);
    if (![256, 257, 258, 259, 262, 273, 277, 279].includes(u16(at))) continue;
    expect([3, 4]).toContain(type);
    const size = type === 3 ? 2 : 4, start = count * size <= 4 ? at + 8 : u32(at + 8);
    tags.set(u16(at), Array.from({ length: count }, (_, n) => type === 3 ? u16(start + n * size) : u32(start + n * size)));
  }
  expect(tags.get(258)).toEqual([8]); // bits/sample
  expect(tags.get(259)).toEqual([1]); // no compression
  expect(tags.get(277) ?? [1]).toEqual([1]); // samples/pixel
  const width = tags.get(256)![0], height = tags.get(257)![0];
  const offsets = tags.get(273)!, counts = tags.get(279)!;
  const data = Buffer.concat(offsets.map((offset, i) => bytes.subarray(offset, offset + counts[i])));
  expect(data.length).toBe(width * height);
  // WhiteIsZero and BlackIsZero both occur across GS device versions.
  if (tags.get(262)![0] === 0) for (let i = 0; i < data.length; i++) data[i] = 255 - data[i];
  return { width, height, data };
}

export function separate(dir: string, name: string, pdf: Uint8Array, dpi = 150, antialias = false) {
  const input = join(dir, `${name}.pdf`);
  writeFileSync(input, pdf);
  run("gs", ["-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-sDEVICE=tiffsep", `-r${dpi}`, ...(antialias ? ["-dGraphicsAlphaBits=4", "-dTextAlphaBits=4"] : []), "-sCompression=none", `-sOutputFile=${join(dir, `${name}-%d.tif`)}`, input]);
  const plates = new Map<string, GrayPlate>();
  for (const file of readdirSync(dir)) {
    const match = file.match(new RegExp(`^${name}-1\\((.+)\\)\\.tif$`));
    if (match) plates.set(match[1], grayTiff(join(dir, file)));
  }
  return plates;
}
