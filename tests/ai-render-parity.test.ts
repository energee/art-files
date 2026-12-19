import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildAiFile, buildPrintPdf } from "../src/pdf/build";
import { processRaster } from "./ai-render";
import { maskFixture, shippedFixture, vectorFixture } from "./fixtures/ai-matrix";
import { separate } from "./print-plates";

const DPI = 600;
interface Raster { width: number; height: number; data: Buffer }

// Charge differences only to a nearby transition in the same channel. A
// lost counter fails the reverse check even if every pixel of it was an edge.
function compare(name: string, reference: Raster, actual: Raster, radius: number, process?: [Raster, Raster]) {
  const { width, height, data: a } = reference;
  const b = actual.data;
  expect([actual.width, actual.height, b.length], name).toEqual([width, height, a.length]);
  if (a.equals(b)) return;
  const channels = a.length / (width * height);
  let changed = 0, outside = 0, left = width, right = 0, top = height, bottom = 0;
  const samples: string[] = [];
  const contains = (pixels: Buffer, x: number, y: number, c: number, value: number, radius: number) => {
    let low = 255, high = 0;
    for (let row = Math.max(0, y - radius); row <= Math.min(height - 1, y + radius); row++) {
      for (let col = Math.max(0, x - radius); col <= Math.min(width - 1, x + radius); col++) {
        const p = pixels[(row * width + col) * channels + c];
        low = Math.min(low, p);
        high = Math.max(high, p);
        if (low <= value && value <= high) return true;
      }
    }
    return false;
  };
  for (let i = 0; i < a.length; i += channels) {
    if (a[i] === b[i] && (channels === 1 || (a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]))) continue;
    const x = (i / channels) % width, y = Math.floor(i / channels / width);
    changed++;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    for (let c = 0; c < channels; c++) {
      if (a[i + c] === b[i + c]) continue;
      if (radius) {
        const j = i + c;
        const nearPrint = contains(a, x, y, c, b[j], radius);
        const nearAi = contains(b, x, y, c, a[j], radius);
        if (nearPrint && nearAi) continue;
        // A stair step at the very tip of a V/A can move its apex several
        // pixels along the bisector. One edge must still be within 1px.
        if (radius > 1 && ((contains(a, x, y, c, b[j], 1) && contains(b, x, y, c, a[j], 5))
          || (contains(b, x, y, c, a[j], 1) && contains(a, x, y, c, b[j], 5)))) continue;
        // Poppler antialiases touching keylines separately. Allow a
        // partial-coverage seam, not a full-contrast line. At least one
        // side must have a transition in the immediate 3x3 neighbourhood.
        if (channels === 3 && Math.abs(a[j] - b[j]) <= 80 &&
            (contains(a, x, y, c, b[j], 1) || contains(b, x, y, c, a[j], 1))) continue;
        // Ghostscript's binary Black raster can close a subpixel gap
        // between letters. Only accept a one-pixel gap if Poppler sees
        // the same uninked gap in BOTH files at this coordinate.
        if (process && a[j] === 0 && b[j] === 255 && b[j - 1] === 0 && b[j + 1] === 0 &&
            process.every((art) => {
              const p = (y * art.width + x) * 3;
              return Math.min(art.data[p], art.data[p + 1], art.data[p + 2]) >= 230;
            })) continue;
      }
      outside++;
      if (samples.length < 6) samples.push(`(${x},${y}) ${a[i + c]}→${b[i + c]}`);
      break;
    }
  }
  expect.soft(outside, `${name}: ${changed} changed px in [${left},${top}..${right},${bottom}]; outside ${radius}px: ${samples.join(", ")}`).toBe(0);
}

// Live type hinting vs filled outlines: 2 px (0.24 pt) on process contours,
// with the acute-tip exception above. The spot pass uses glyph paths: one
// pixel (0.12pt) for expanded curves. No allowance for raster-only controls.
it.each([
  { name: "vector-only type and nested SVG", fixture: () => vectorFixture(), process: 2, spot: 1 },
  { name: "opaque and alpha rasters with a tinted mask", fixture: maskFixture, process: 0, spot: 0 },
  { name: "shipped Collab off", fixture: () => shippedFixture(false), process: 2, spot: 1 },
  { name: "shipped Collab on", fixture: () => shippedFixture(true), process: 2, spot: 1 },
])("matches the print PDF at 600 dpi: $name", async ({ fixture, process, spot }) => {
  const { items, input } = fixture();
  const print = await buildPrintPdf(items, input);
  const ai = await buildAiFile(items, input);
  const rgb: [Raster, Raster] = [await processRaster(print, DPI), await processRaster(ai, DPI)];
  compare("Poppler process", ...rgb, process);
  const dir = mkdtempSync(join(tmpdir(), "ai-plates-"));
  try {
    const reference = separate(dir, "print", print, DPI);
    const actual = separate(dir, "ai", ai, DPI);
    const expected = ["Black", "Cyan", "Magenta", "White Ink", "Yellow"];
    expect([...reference.keys()].sort()).toEqual(expected);
    expect([...actual.keys()].sort()).toEqual(expected);
    for (const name of expected) {
      const plate = reference.get(name)!;
      expect([plate.width, plate.height]).toEqual([rgb[0].width, rgb[0].height]);
      compare(name, plate, actual.get(name)!, name === "White Ink" ? spot : process, name === "Black" ? rgb : undefined);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
