import { expect, it } from "vitest";
import { highlightPixelDifferences } from "../src/components/masterComparisonPixels";

it("marks only actual pixel changes, including transparency and a one-level color change", () => {
  const before = new Uint8ClampedArray([
    80, 90, 100, 255,
    80, 90, 100, 255,
    80, 90, 100, 255,
    220, 10, 40, 0,
  ]);
  const after = new Uint8ClampedArray([
    80, 90, 100, 255,
    81, 90, 100, 255,
    80, 90, 100, 128,
    0, 180, 20, 0,
  ]);
  const output = new Uint8ClampedArray(before.length);
  expect(highlightPixelDifferences(before, after, output)).toBe(2);
  expect([...output]).toEqual([
    255, 0, 255, 0,
    255, 0, 255, 96,
    255, 0, 255, 127,
    255, 0, 255, 0,
  ]);
});

it("detects deleted opaque black art against transparent padding", () => {
  const before = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0]);
  const after = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0]);
  const output = new Uint8ClampedArray(before.length);
  expect(highlightPixelDifferences(before, after, output)).toBe(1);
  expect(output[3]).toBe(255);
  expect(output[7]).toBe(0);
});
