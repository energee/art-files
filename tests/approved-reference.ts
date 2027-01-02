import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { Box, Raster } from "../scripts/golden-diff.mjs";

export type ReferencePlate = "art" | "mask";

/** These zero-change reviews preserve the entire approved plate, not red
 * change overlays. Never derive a reference from the output under test. */
export function approvedReference(collab: boolean, plate: ReferencePlate): PNG {
  const state = collab ? "on" : "off";
  const suffix = collab && plate === "mask" ? "unused-art" : "tracked-faces";
  return PNG.sync.read(readFileSync(new URL(`./goldens/collab-${state}-${plate}-${suffix}.diff.png`, import.meta.url)));
}

/** Area-average the approved raster, without inventing a new approval.
 * Used only for bounded previews and cross-backend spot comparisons. */
export function resizeReference(reference: Raster, width: number, height: number): Raster {
  const data = new Uint8Array(width * height * 4);
  const sx = reference.width / width, sy = reference.height / height;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const left = x * sx, right = (x + 1) * sx, top = y * sy, bottom = (y + 1) * sy;
    const i = (y * width + x) * 4;
    let red = 0, green = 0, blue = 0;
    for (let row = Math.floor(top); row < Math.min(reference.height, Math.ceil(bottom)); row++) {
      const vertical = Math.min(bottom, row + 1) - Math.max(top, row);
      for (let col = Math.floor(left); col < Math.min(reference.width, Math.ceil(right)); col++) {
        const weight = vertical * (Math.min(right, col + 1) - Math.max(left, col));
        const at = (row * reference.width + col) * 4;
        red += reference.data[at] * weight;
        green += reference.data[at + 1] * weight;
        blue += reference.data[at + 2] * weight;
      }
    }
    data[i] = Math.round(red / (sx * sy));
    data[i + 1] = Math.round(green / (sx * sy));
    data[i + 2] = Math.round(blue / (sx * sy));
    data[i + 3] = 255;
  }
  return { width, height, data };
}

const fade = (value: number) => 255 - ((255 - value) >> 2);

interface Tolerance {
  radius?: number;
  delta?: number;
  partialCoverage?: number;
  maxOutside?: number;
}

interface Comparison {
  changed: number;
  outside: number;
  bbox: Box | null;
  samples: string[];
  transparent: number;
}

/** Bidirectional local channel envelopes bound contour antialiasing; the
 * optional partial-coverage rule handles touching contours. Radius is in
 * raster pixels, channel tolerances in quarter-ink levels. */
export function compareReference(reference: Raster, actual: Raster, { radius = 0, delta = 0, partialCoverage = 0 }: Tolerance = {}): Comparison {
  const { width, height } = reference;
  if (actual.width !== width || actual.height !== height || actual.data.length !== reference.data.length)
    throw new Error(`Approved dimensions ${width}x${height}, actual ${actual.width}x${actual.height}`);
  let changed = 0, outside = 0, transparent = 0, left = width, right = -1, top = height, bottom = -1;
  const samples: string[] = [];
  function contains(pixels: Uint8Array, x: number, y: number, channel: number, value: number, faded: boolean) {
    let low = 255, high = 0;
    for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
      for (let nx = Math.max(0, x - radius); nx <= Math.min(width - 1, x + radius); nx++) {
        const raw = pixels[(ny * width + nx) * 4 + channel];
        const v = faded ? raw : fade(raw);
        low = Math.min(low, v);
        high = Math.max(high, v);
        if (value >= low - delta && value <= high + delta) return true;
      }
    }
    return false;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    let different = false, unmatched = actual.data[i + 3] !== 255;
    if (unmatched) transparent++;
    for (let c = 0; c < 3; c++) {
      const a = reference.data[i + c], b = fade(actual.data[i + c]);
      if (a === b) continue;
      different = true;
      if (Math.abs(a - b) <= delta) continue;
      const nearReference = contains(reference.data, x, y, c, b, true);
      const nearActual = contains(actual.data, x, y, c, a, false);
      if (nearReference && nearActual) continue;
      // Same partial-coverage seam rule as ai-render-parity: touching
      // contours can have different AA coverage, but not a full-contrast
      // missing line. At least one immediate contour must still match.
      if (Math.abs(a - b) <= partialCoverage && (nearReference || nearActual)) continue;
      unmatched = true;
    }
    if (different || unmatched) changed++;
    if (!unmatched) continue;
    outside++;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    if (samples.length < 8) samples.push(`${x},${y}: ${Array.from(actual.data.subarray(i, i + 3)).join(",")}`);
  }
  return { changed, outside, bbox: outside ? { x: left, y: top, w: right - left + 1, h: bottom - top + 1 } : null, samples, transparent };
}

export function assertReference(name: string, reference: Raster, actual: Raster, tolerance: Tolerance = {}): Comparison {
  const { radius = 0, delta = 0, partialCoverage = 0, maxOutside = 0 } = tolerance;
  const comparison = compareReference(reference, actual, tolerance);
  if (comparison.outside <= maxOutside && !comparison.transparent) return comparison;
  const directory = join(import.meta.dirname, "..", "out", "references", name);
  mkdirSync(directory, { recursive: true });
  const image = new PNG({ width: actual.width, height: actual.height });
  image.data.set(actual.data);
  writeFileSync(join(directory, "actual.png"), PNG.sync.write(image));
  image.data.set(reference.data);
  writeFileSync(join(directory, "approved.png"), PNG.sync.write(image));
  // Exact differences stay visible here, including tolerated AA contours.
  for (let i = 0; i < image.data.length; i += 4) {
    const differs = actual.data[i + 3] !== 255 || image.data[i] !== fade(actual.data[i]) ||
      image.data[i + 1] !== fade(actual.data[i + 1]) || image.data[i + 2] !== fade(actual.data[i + 2]);
    if (differs) image.data.set([255, 0, 0, 255], i);
  }
  writeFileSync(join(directory, "diff.png"), PNG.sync.write(image));
  const diagnostic = { name, radius, delta, partialCoverage, maxOutside, ...comparison };
  writeFileSync(join(directory, "comparison.json"), JSON.stringify(diagnostic, null, 2));
  throw new Error(`${name}: ${comparison.outside} pixels outside ${radius}px/${delta}-level AA envelope (limit ${maxOutside}); ${comparison.changed} changed; bbox ${JSON.stringify(comparison.bbox)}; samples ${comparison.samples.join("; ")}. Evidence: ${directory}. Do not replace the approved reference.`);
}
