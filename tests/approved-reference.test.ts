import { expect, it } from "vitest";
import type { Raster } from "../scripts/golden-diff.mjs";
import { compareReference, resizeReference } from "./approved-reference";

function raster(values: number[], approved = false): Raster {
  const data = new Uint8Array(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const v = approved ? 255 - ((255 - values[i]) >> 2) : values[i];
    data.set([v, v, v, 255], i * 4);
  }
  return { width: values.length, height: 1, data };
}

it("permits a bounded antialiased contour but not shifted solid ink", () => {
  const reference = raster([255, 255, 0, 0, 0, 255, 255], true);
  expect(compareReference(reference, raster([255, 230, 15, 0, 15, 230, 255]), { radius: 1, delta: 1 }).outside).toBe(0);
  expect(compareReference(reference, raster([255, 255, 255, 255, 0, 0, 0]), { radius: 1, delta: 1 }).outside).toBeGreaterThan(0);
});

it("checks both directions when a counter is filled or an isolated mark is lost", () => {
  const withCounter = raster([0, 0, 255, 0, 0], true);
  expect(compareReference(withCounter, raster([0, 0, 0, 0, 0]), { radius: 1, delta: 1, partialCoverage: 32 }).outside).toBe(1);
  const withMark = raster([255, 255, 0, 255, 255], true);
  expect(compareReference(withMark, raster([255, 255, 255, 255, 255]), { radius: 1, delta: 1, partialCoverage: 32 }).outside).toBe(1);
});

it("keeps low-contrast interior color changes outside the contour allowance", () => {
  const reference = raster([0, 0, 0, 0, 0], true);
  const actual = raster([64, 64, 64, 64, 64]);
  expect(compareReference(reference, actual, { radius: 2, delta: 1, partialCoverage: 32 }).outside).toBe(5);
});

it("area-averages fractional bins without dropping a thin approved mark", () => {
  const reference = resizeReference(raster([0, 255, 255], true), 2, 1);
  expect(Array.from(reference.data)).toEqual([213, 213, 213, 255, 255, 255, 255, 255]);
});

it("rejects page geometry and transparent canvas regressions", () => {
  const reference = raster([255, 255], true);
  expect(() => compareReference(reference, raster([255]), { radius: 2, delta: 1 })).toThrow("Approved dimensions 2x1, actual 1x1");
  const actual = raster([255, 255]);
  actual.data[3] = 0;
  const comparison = compareReference(reference, actual, { radius: 2, delta: 1, maxOutside: 160 });
  expect(comparison.outside).toBe(1);
  expect(comparison.transparent).toBe(1);
});
