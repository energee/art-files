// soft-proof.test.ts — Proof colors' vector and raster mapping (src/softProof.ts).
import { execFileSync } from "node:child_process";
import engine from "jscolorengine";
import { beforeAll, expect, it } from "vitest";
import { createPrinterTransform } from "../src/icc";
import type { PrinterProfile, PrinterTransform } from "../src/icc";
import { cssFill, parseFill } from "../src/layout";
import { createSoftProof } from "../src/softProof";
import type { SoftProof } from "../src/softProof";
import type { Fill } from "../src/types";
import { printerProfile } from "./icc-fixture";

let profile: PrinterProfile;
let proof: SoftProof;
let printer: PrinterTransform;
let reverse: engine.Transform;
let reversePixels: engine.Transform;

beforeAll(() => {
  profile = printerProfile();
  proof = createSoftProof(profile);
  printer = createPrinterTransform(profile);
  const output = new engine.Profile();
  output.loadBinary(profile.bytes);
  reverse = new engine.Transform({ dataFormat: "device", lutMode: "int", BPC: true });
  reverse.create(output, "*sRGB", engine.eIntent.relative);
  reversePixels = new engine.Transform({ dataFormat: "int8", buildLut: true, lutMode: "int", BPC: true });
  reversePixels.create(output, "*sRGB", engine.eIntent.relative);
});

function display(inks: readonly number[]): string {
  const rgb = reverse.transform<number[]>(inks);
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0")).join("")}`;
}

function channels(fill: string): number[] {
  return [1, 3, 5].map((at) => parseInt(fill.slice(at, at + 2), 16));
}

it("proofs non-neutral vectors through the exact PDF separation", () => {
  for (const fill of ["#d0b070", "#336699", "#ff0000", "#00ffff"] as const) {
    const expected = display(printer.convert(parseFill(fill).rgb));
    expect(proof.color(fill)).toBe(expected);
  }
  expect(proof.color("#d0b070")).not.toBe("#d0b070");
});

it("keeps neutral vectors K-only rather than applying raster separation", () => {
  for (const fill of ["#000000", "#404040", "#808080", "#ffffff", "none"] as const) {
    const { r } = parseFill(fill).rgb;
    expect(proof.color(fill)).toBe(display([0, 0, 0, 1 - r]));
  }
  expect(proof.color("#808080")).not.toBe(proof.color("#808080", true));
});

it("sends explicit fractional CMYK directly to the printer-to-sRGB transform", () => {
  let fractionalDifference = false;
  for (let step = 0; step < 32; step++) {
    const percentages = [12.5 + step / 7, 33.333, 0.125, 48.75];
    const fill = `cmyk(${percentages.join(",")})` as Fill;
    const inks = percentages.map((value) => value / 100);
    const expected = display(inks);
    expect(proof.color(fill)).toBe(expected);
    const quantized = inks.map((value) => Math.round(value * 255) / 255);
    if (display(quantized) !== expected) fractionalDifference = true;
  }
  // The fixture exercises fractional inks that would visibly change if the
  // vector path accidentally quantized percentages to 8-bit image samples.
  expect(fractionalDifference).toBe(true);
});

it("agrees with Ghostscript's relative-colorimetric CMYK display conversion", () => {
  const reference = execFileSync("gs", [
    "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=ppmraw", "-g1x1", "-r72", "-sOutputFile=%stdout",
    "-dRenderIntent=1", "-dBlackPtComp=1", "-c", "0.125 0.33333 0.00125 0.4875 setcmykcolor 0 0 1 1 rectfill showpage",
  ]).subarray(-3);
  const actual = channels(proof.color("cmyk(12.5,33.333,0.125,48.75)"));
  for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - reference[i])).toBeLessThanOrEqual(5);
});

it("proofs raster tints after cssFill RGB rendering, including CMYK and neutrals", () => {
  for (const fill of ["cmyk(100,0,0,0)", "cmyk(12.5,33.333,0.125,48.75)", "#808080", "none"] as const) {
    const rendered = cssFill(fill) as Fill;
    const data = new Uint8ClampedArray([...channels(rendered), 73]);
    proof.rgba(data);
    expect(channels(proof.color(fill, true))).toEqual([...data.subarray(0, 3)]);
    expect(proof.color(fill, true)).toBe(proof.color(rendered, true));
    expect(data[3]).toBe(73);
  }
  expect(proof.color("cmyk(100,0,0,0)", true)).not.toBe(proof.color("cmyk(100,0,0,0)"));
});

it("round-trips packed raster RGB through the PDF inks while preserving every alpha byte", () => {
  const backing = new Uint8ClampedArray(256 * 4 + 8).fill(79);
  const data = backing.subarray(4, -4);
  const rgb = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    data[i * 4] = rgb[i * 3] = i;
    data[i * 4 + 1] = rgb[i * 3 + 1] = (i * 73) % 256;
    data[i * 4 + 2] = rgb[i * 3 + 2] = (i * 109) % 256;
    data[i * 4 + 3] = i;
  }
  const expected = reversePixels.array<Uint8ClampedArray>(printer.pixels(rgb), false, false);
  proof.rgba(data);
  for (let i = 0; i < 256; i++) {
    expect([...data.subarray(i * 4, i * 4 + 3)]).toEqual([...expected.subarray(i * 3, i * 3 + 3)]);
    expect(data[i * 4 + 3]).toBe(i);
  }
  expect([...backing.subarray(0, 4)]).toEqual([79, 79, 79, 79]);
  expect([...backing.subarray(-4)]).toEqual([79, 79, 79, 79]);

  // Reuse the enlarged scratch buffer for a smaller image, then an empty one.
  const small = new Uint8ClampedArray([208, 176, 112, 0]);
  proof.rgba(small);
  expect([...small]).toEqual([...channels(proof.color("#d0b070", true)), 0]);
  proof.rgba(new Uint8ClampedArray(0));
});

it("rejects a CMYK profile without any reverse table specifically for proofing", () => {
  const bytes = new Uint8Array(profile.bytes);
  const view = new DataView(bytes.buffer);
  const count = view.getUint32(128);
  for (let i = 0; i < count; i++) {
    const at = 132 + i * 12;
    const tag = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (tag.startsWith("A2B")) bytes.set([0, 0, 0, 0], at);
  }
  expect(() => createSoftProof({ name: profile.name, bytes })).toThrow("Missing ICC reverse conversion table");
});
