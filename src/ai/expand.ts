// expand.ts — stroke expansion for the Illustrator (.ai) export (#597,
// docs/plans/ai-export.md). The print PDF draws a keyline as a live 2w
// round-joined stroke under the fill; its visible part is the shape dilated
// by w. `dilate` computes that outline as filled path data, so the .ai file
// carries no live stroke. Skia PathOps (canvaskit-wasm/full, BSD-3) does the
// geometry; its 8 MB wasm loads on the first call only, never with the app.
import type { CanvasKit, Path, PathBuilder } from "canvaskit-wasm";

let kit: Promise<CanvasKit> | undefined;

/** CanvasKit, loaded once. Node (tests, scripts/) reads the wasm beside the
 *  module; the webview fetches Vite's hashed asset, which needs
 *  'wasm-unsafe-eval' in the Tauri CSP (src-tauri/tauri.conf.json). */
function canvasKit(): Promise<CanvasKit> {
  kit ??= (async () => {
    const { default: init } = await import("canvaskit-wasm/full");
    if (globalThis.process?.versions?.node) return init();
    const { default: wasm } = await import("canvaskit-wasm/bin/full/canvaskit.wasm?url");
    return init({ locateFile: () => wasm });
  })().catch((error) => {
    kit = undefined;
    throw error;
  });
  return kit;
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/** M/L/C/Z path data. Quads are raised to cubics exactly; conics (Skia's
 *  round joins and caps, at most 90° each) take the standard one-cubic
 *  approximation, under 0.03% of the radius off. */
function cubicOnly(ck: CanvasKit, path: Path): string {
  const c = path.toCmds();
  const out: string[] = [];
  let x = 0, y = 0;
  for (let i = 0; i < c.length;) {
    const verb = c[i++];
    if (verb === ck.MOVE_VERB || verb === ck.LINE_VERB) {
      [x, y] = [c[i++], c[i++]];
      out.push(`${verb === ck.MOVE_VERB ? "M" : "L"}${fmt(x)} ${fmt(y)}`);
    } else if (verb === ck.QUAD_VERB || verb === ck.CONIC_VERB) {
      const [px, py, ex, ey] = [c[i++], c[i++], c[i++], c[i++]];
      const wt = verb === ck.CONIC_VERB ? c[i++] : 1;
      const k = (4 * wt) / (3 * (1 + wt));
      out.push(`C${fmt(x + k * (px - x))} ${fmt(y + k * (py - y))} ${fmt(ex + k * (px - ex))} ${fmt(ey + k * (py - ey))} ${fmt(ex)} ${fmt(ey)}`);
      [x, y] = [ex, ey];
    } else if (verb === ck.CUBIC_VERB) {
      const p = c.slice(i, i + 6);
      i += 6;
      out.push(`C${Array.from(p, fmt).join(" ")}`);
      [x, y] = [p[4], p[5]];
    } else if (verb === ck.CLOSE_VERB) {
      out.push("Z");
    } else {
      throw new Error(`Unknown path verb ${verb}`);
    }
  }
  return out.join("");
}

// Skia's curve tolerance is 1 / (4 * precision) in path units (points).
// Leave room within 0.01 pt for rounding when writing the cubic outline.
const STROKE_PRECISION = 32;

function union(ck: CanvasKit, a: Path, b: Path): Path {
  const result = ck.Path.MakeFromOp(a, b, ck.PathOp.Union);
  if (!result) throw new Error("dilate: stroke expansion failed");
  return result;
}

/** The on-curve points, never the control handles. */
function anchors(ck: CanvasKit, path: Path) {
  const c = path.toCmds();
  let n = 0;
  for (let i = 0; i < c.length;) {
    const verb = c[i++];
    if (verb === ck.CLOSE_VERB) continue;
    if (verb === ck.CUBIC_VERB) i += 4;
    else if (verb === ck.QUAD_VERB || verb === ck.CONIC_VERB) i += 2;
    c[n++] = c[i++];
    c[n++] = c[i++];
    if (verb === ck.CONIC_VERB) i++;
  }
  return c.subarray(0, n);
}

// Skia can fold a wide stroke back through a tiny contour (e.g. an i-dot).
// No boundary belongs inside the radius of an on-curve point. Union only
// discs that meet such a fold: the 0.01 pt inset excludes normal rounding
// error and leaves the actual silhouette to the stroker.
function bridge(ck: CanvasKit, fill: Path, outline: Path, w: number): Path | undefined {
  const radius = w - 0.01;
  if (radius <= 0) return;
  const source = anchors(ck, fill), edge = anchors(ck, outline);
  let builder: PathBuilder | undefined;
  let discs: Path | undefined;
  try {
    for (let i = 0; i < source.length; i += 2) {
      const x = source[i], y = source[i + 1];
      for (let j = 0; j < edge.length; j += 2) {
        const dx = edge[j] - x, dy = edge[j + 1] - y;
        if (dx * dx + dy * dy >= radius * radius) continue;
        builder ??= new ck.PathBuilder();
        builder.addCircle(x, y, radius);
        break;
      }
    }
    if (!builder) return;
    discs = builder.detach();
    return union(ck, outline, discs);
  } finally {
    builder?.delete();
    discs?.delete();
  }
}

function expandPath(ck: CanvasKit, d: string, w: number): Path {
  const fill = ck.Path.MakeFromSVGString(d);
  if (!fill) throw new Error("dilate: unparseable SVG path data");
  let stroke: Path | null = null, outline: Path | undefined;
  try {
    stroke = fill.makeStroked({
      width: 2 * w, precision: STROKE_PRECISION,
      join: ck.StrokeJoin.Round, cap: ck.StrokeCap.Round,
    });
    if (!stroke) throw new Error("dilate: stroke expansion failed");
    outline = union(ck, stroke, fill);
    const repaired = bridge(ck, fill, outline, w);
    if (repaired) return repaired;
    const result = outline;
    outline = undefined; // ownership transfers to the caller
    return result;
  } finally {
    stroke?.delete();
    outline?.delete();
    fill.delete();
  }
}

/**
 * The keyline outline of `paths` (SVG path data, nonzero fill) at keyline
 * width `w` pt: stroke(2w, round join and cap) ∪ fill, as one even-odd,
 * cubic-only path, so overlapping inputs leave no seam. An open centre-line
 * becomes its round-capped band, as the print PDF's live stroke draws it.
 * Draw it in the stroke colour, then the original fill on top. Returns []
 * when there is nothing to draw (no paths, or w is not positive).
 */
export async function dilate(paths: readonly string[], w: number): Promise<string[]> {
  if (!(w > 0) || !paths.length) return [];
  const ck = await canvasKit();
  // Like drawSvgPath, fill each string independently before combining it.
  let all = expandPath(ck, paths[0], w);
  try {
    for (let i = 1; i < paths.length; i++) {
      const next = expandPath(ck, paths[i], w);
      try {
        const merged = union(ck, all, next);
        all.delete();
        all = merged;
      } finally {
        next.delete();
      }
    }
    // Keep PathOps' even-odd rule. makeAsWinding can orient a counter
    // like its parent after unions (e.g. the o in the Lolev wordmark).
    const d = cubicOnly(ck, all);
    return d ? [d] : [];
  } finally {
    all.delete();
  }
}
