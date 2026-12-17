// icc.test.ts — printer profile validation and the shared transform (src/icc.ts).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createPrinterTransform, profileBytes } from "../src/icc";
import { printerProfile } from "./icc-fixture";

it("matches Ghostscript's relative colorimetric conversion of sRGB gold for vectors and pixels", () => {
  const transform = createPrinterTransform(printerProfile());
  const vector = transform.convert({ r: 208 / 255, g: 176 / 255, b: 112 / 255 });
  const pixels = transform.pixels(new Uint8Array([208, 176, 112, 255, 255, 255]));
  expect([...pixels.slice(0, 4)]).toEqual(vector.map((ink) => Math.round(ink * 255)));
  expect([...pixels.slice(4)]).toEqual([0, 0, 0, 0]);
  const reference = execFileSync("gs", [
    "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=pamcmyk32", "-g1x1", "-r72", "-sOutputFile=%stdout",
    "-dRenderIntent=1", "-dBlackPtComp=1", "-c", "208 255 div 176 255 div 112 255 div setrgbcolor 0 0 1 1 rectfill showpage",
  ]).subarray(-4);
  // Different interpolation grids and sRGB curves can shift 8-bit samples slightly.
  for (let i = 0; i < 4; i++) expect(Math.abs(pixels[i] - reference[i])).toBeLessThanOrEqual(4);
});

it("rejects source profiles, truncated data, unsupported versions and missing output tables", () => {
  const name = "press.icc";
  const rgb = readFileSync("color-profiles/sRGB-v2-magic.icc");
  expect(() => createPrinterTransform({ name, bytes: rgb })).toThrow();
  const { bytes } = printerProfile();
  expect(() => createPrinterTransform({ name, bytes: bytes.subarray(0, 128) })).toThrow();
  const unsupported = new Uint8Array(bytes);
  unsupported[8] = 5;
  expect(() => createPrinterTransform({ name, bytes: unsupported })).toThrow();
  const empty = new Uint8Array(bytes);
  empty.fill(0, 128, 132);
  expect(() => createPrinterTransform({ name, bytes: empty })).toThrow();
});

// Review #858: a valid profile followed by padding (LittleCMS loads it) must
// import, and the PDF embeds only the declared profile.
it("accepts trailing bytes after the declared profile size and still rejects a truncated one", () => {
  const { bytes } = printerProfile();
  const padded = new Uint8Array([...bytes, 0, 0, 0, 0, 0, 0, 0, 0]);
  const transform = createPrinterTransform({ name: "padded.icc", bytes: padded });
  const reference = createPrinterTransform({ name: "press.icc", bytes });
  expect(transform.convert({ r: 0.8, g: 0.6, b: 0.4 })).toEqual(reference.convert({ r: 0.8, g: 0.6, b: 0.4 }));
  expect(profileBytes(padded)).toEqual(new Uint8Array(bytes));
  expect(() => createPrinterTransform({ name: "short.icc", bytes: bytes.subarray(0, bytes.length - 1) })).toThrow();
});
