// draw.ts — the canvas backend: walks the display list (planLayers.ts's
// PlacedLayer[], planned by the caller from the resolved v3 layers) and
// paints one plate into a 2D context. Same Mode semantics as pdf/build.ts — art
// paints fills over the texture, mask paints knockout white / white-ink blue
// — but no y-flip (canvas and the plan are both top-left origin). Text
// strokes DO carry the same cavity bridge the PDF backend uses; Skia
// underpaints a wide stroke's interior just as pdf.js does (see
// bridgeOffsets in strokes.ts). Font names (labelFontCss, FACE_WEIGHT) come
// from fontCatalog.ts, which is Node-safe; the faces themselves still arrive
// through the fonts.ts gate: callers must have awaited loadLabelFaces() for the
// same family as the `fontCss` passed in, plus every family a text layer
// overrides with (only those load, #411), so each CSS family resolves — a
// missing face would silently measure wrong, which is exactly what the gate
// exists to prevent.
import { digitStartX, type Mode, type MeasureFace, type PlacedBarcode, type PlacedText, type PlanAssets } from "../plan";
import { pageDrawsOn, type PlacedLayer, type PlacedPage } from "../planLayers";
import type { Fill, Style } from "../types";
import type { SoftProof } from "../softProof";
import { bridgeOffsets } from "../strokes";
import { FACE_WEIGHT, labelFontCss } from "../fontCatalog";
import * as L from "../layout";

// TypeScript note: some lib.dom versions lack `letterSpacing` on the 2D
// context type; declared locally rather than `as any` per call site.
interface Ctx2DLetterSpacing { letterSpacing: string }
type Ctx = (CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) & Ctx2DLetterSpacing;

/** Whether the engine's 2D context implements letterSpacing (Safari/WKWebView
 *  gained it in 17.4). Older engines silently IGNORE the assignment, so
 *  tracked text would paint narrower than the plan placed it — drawText
 *  falls back to per-glyph advances there instead. Detected once; in Node
 *  (vitest hands in fake contexts, nothing rasterizes) the normal path is
 *  fine and `document` doesn't exist, so absence of DOM means "supported". */
const CANVAS_LETTER_SPACING =
  typeof document === "undefined"
  || "letterSpacing" in (document.createElement("canvas").getContext("2d") ?? {});

export interface CanvasAssets {
  /** Decoded bitmaps by asset id — the id every `image` and `page` item
   *  carries in `asset`: collab slots, custom art, the background texture and
   *  the metallic mask alike. A key absent, or explicitly null (decode failed
   *  or hasn't finished), stays a no-op — the plan places a rect from a
   *  stored aspect alone before/without bytes ever loading. The page roles
   *  fall back as before: no background bitmap = bare stock, no mask bitmap
   *  = the white-ink flood. A page bitmap is resampled once and cached by
   *  identity (pageLayer, #412): pass a new object for new pixels, never a
   *  canvas repainted in place. */
  images?: Record<string, CanvasImageSource | null | undefined>;
  /** Display-only, alpha-preserving transforms of the original bitmaps. */
  proofImages?: CanvasAssets["images"];
  /** Display-only art paint conversion; never used by the mask plate. */
  proof?: Pick<SoftProof, "color" | "flagged" | "warningOnly">;
  /** Gamut warning: per image asset, an alpha mask of its out-of-gamut
   *  pixels (useSoftProof.ts), striped over the art like flagged inks. */
  gamutFlags?: Record<string, CanvasImageSource>;
}

/** Everything a view needs to render label plates from the display list:
 *  the face-aware measure, the plan's asset descriptors, the decoded
 *  bitmaps, and the skip set (layer eyes + the in-place edit session). */
export interface CanvasRenderSource {
  m: MeasureFace;
  planAssets: PlanAssets;
  drawAssets: CanvasAssets;
  skip: { has(id: string): boolean };
  /** The registered CSS font-family for this source's family (labelFontCss
   *  of the master's fontFamily) — the same string the faces were loaded
   *  under, so drawPlate's text/barcode calls resolve the right glyphs. */
  fontCss: string;
}

/** Path2D per path ARRAY, parsed once: every keystroke replans and repaints
 *  the plate, but logo.ts (parseLogo) and qr.ts (qrPaths) memoize the arrays
 *  they hand the plan, so the same array comes back plan after plan and
 *  re-parsing it was the repaint's fixed cost. Keyed by the array itself so
 *  each entry lives exactly as long as the upstream cache keeps the array:
 *  qrPaths and parseLogo both drop a resize drag's intermediate sizes, and
 *  their Path2Ds go with them. A plan whose arrays are built fresh (not
 *  memoized upstream) just misses, as before this cache. */
const path2dCache = new WeakMap<readonly string[], Path2D[]>();
const path2ds = (paths: readonly string[]): Path2D[] => {
  let p = path2dCache.get(paths);
  if (!p) path2dCache.set(paths, (p = paths.map((d) => new Path2D(d))));
  return p;
};

/** The page art resampled once at plate resolution, per bitmap (#412).
 *  The texture and mask are static between keystrokes, but drawImage from a
 *  full-size upload into a 600-DPI plate was a full resample on every repaint;
 *  now a repaint is a 1:1 blit of this layer. One entry per bitmap, repainted
 *  when the cover-fit rect or the plate's pixel size changes (a zoom re-raster,
 *  or the 3D view drawing the same bitmap at texture size). Keyed on the
 *  bitmap's identity, so a source must never be redrawn in place (see
 *  CanvasAssets). WeakMap so a replaced upload's layer goes with it. */
interface PageLayer { key: string; canvas: HTMLCanvasElement }
const pageLayerCache = new WeakMap<object, PageLayer>();
function pageLayer(bmp: CanvasImageSource, r: PlacedPage, w: number, h: number): HTMLCanvasElement {
  const key = `${r.x},${r.y},${r.w},${r.h},${w},${h}`;
  let hit = pageLayerCache.get(bmp);
  if (!hit || hit.key !== key) {
    // Reuse this bitmap's canvas on a re-key: assigning width/height clears it
    // and swaps its backing store now, where a fresh canvas per zoom settle
    // would leave the old plate-sized one waiting on GC.
    const canvas = hit?.canvas ?? document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const lc = canvas.getContext("2d")!;
    const scale = w / L.PAGE.w;
    lc.setTransform(scale, 0, 0, scale, 0, 0);
    lc.drawImage(bmp, r.x, r.y, r.w, r.h);
    pageLayerCache.set(bmp, (hit = { key, canvas }));
  }
  return hit.canvas;
}

/** Mask-mode paint: knockout (white) or white-ink (blue). */
const cssMask = (layer: Style["layer"]) =>
  layer === "metallic" ? L.WHITE_HEX : L.MASK_BLUE_HEX;
/** An element's paint for the plate — psd/build.ts's paint() and
 *  pdf/build.ts's ink(), in CSS. Art-mode "none" is white, CMYK its RGB
 *  approximation (layout.ts's cssFill); with Proof colors on, the art colour
 *  comes from `proof` instead (useSoftProof.ts). Gamut warning stripes are
 *  drawPlate's Paint, on top. */
const ink = (mode: Mode, fill: Fill, layer: Style["layer"], proof?: CanvasAssets["proof"]) =>
  mode === "art" ? (proof?.color(fill) ?? L.cssFill(fill)) : cssMask(layer);

/** An element's resolved paint: ink(), or the gamut warning's stripes. */
type Paint = (fill: Fill, layer: Style["layer"]) => string | CanvasPattern;

// Gamut warning stripes: 45° magenta bands STRIPE device px wide over the
// art's own colour, so no fill (cmyk(0,100,0,0) is #ff00ff) can pass for
// the warning. One tile per base colour; "" is transparent, for rasters.
const STRIPE = 6;
const stripeTiles = new Map<string, HTMLCanvasElement>();
function stripeTile(base: string): HTMLCanvasElement {
  let tile = stripeTiles.get(base);
  if (tile) return tile;
  if (stripeTiles.size > 64) stripeTiles.clear(); // ponytail: colours on one label are few
  tile = document.createElement("canvas");
  tile.width = tile.height = 2 * STRIPE;
  const t = tile.getContext("2d")!;
  if (base) {
    t.fillStyle = base;
    t.fillRect(0, 0, tile.width, tile.height);
  }
  t.fillStyle = "#ff00ff";
  for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) {
    if ((x + y) % tile.width < STRIPE) t.fillRect(x, y, 1, 1);
  }
  stripeTiles.set(base, tile);
  return tile;
}

/** A stripe pattern for `c` whose bands stay STRIPE device px wide under
 *  the plate's `scale`. */
function stripes(c: Ctx, base: string, scale: number): CanvasPattern {
  const pattern = c.createPattern(stripeTile(base), "repeat")!;
  pattern.setTransform(new DOMMatrix().scale(1 / scale));
  return pattern;
}

/** Stripe the opaque part of `alpha`, drawn at (x, y, w, h) under `c`'s
 *  current transform, in device space over what's already painted: a
 *  plate-sized scratch canvas, source-in, no pixel loop. */
let scratch: HTMLCanvasElement | undefined;
function stripeOver(c: Ctx, alpha: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  scratch ??= document.createElement("canvas");
  scratch.width = c.canvas.width;
  scratch.height = c.canvas.height;
  const s = scratch.getContext("2d")!;
  s.setTransform(c.getTransform());
  s.drawImage(alpha, x, y, w, h);
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.globalCompositeOperation = "source-in";
  s.fillStyle = s.createPattern(stripeTile(""), "repeat")!;
  s.fillRect(0, 0, scratch.width, scratch.height);
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(scratch, 0, 0);
  c.restore();
}

/** A bitmap repainted in `fill`, keeping its alpha — tintRgba's color
 *  overlay done by the compositor (source-in) instead of a pixel loop, so a
 *  fill edit costs a draw, not a decode/re-encode (#414). One entry per
 *  bitmap per plate (the art tint, the mask's blue), so painting both plates
 *  redraws neither. Cache the resolved display color so a proof/profile
 *  switch invalidates the art tint even when its document fill is unchanged. */
const tintCaches: Record<Mode, WeakMap<ImageBitmap, { color: string; canvas: HTMLCanvasElement }>> =
  { art: new WeakMap(), mask: new WeakMap() };
function tinted(bmp: ImageBitmap, color: string, mode: Mode): HTMLCanvasElement {
  const tintCache = tintCaches[mode];
  const hit = tintCache.get(bmp);
  if (hit?.color === color) return hit.canvas;
  const canvas = hit?.canvas ?? document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const c = canvas.getContext("2d")!;
  c.drawImage(bmp, 0, 0);
  c.globalCompositeOperation = "source-in";
  c.fillStyle = color;
  c.fillRect(0, 0, canvas.width, canvas.height);
  tintCache.set(bmp, { color, canvas });
  return canvas;
}

/** Paint one plate from the plan. The canvas's pixel size sets the scale
 *  (width / PAGE.w); the caller sizes it. Page items (the texture, the mask)
 *  paint outside the BLEED_SHIFT translate, exactly like the PDF's
 *  withoutBleedShift: they cover the page and must not move with the
 *  design. */
export function drawPlate(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  plan: readonly PlacedLayer[],
  assets: CanvasAssets,
  mode: Mode,
  // Required, no poppins default: a caller that forgot to thread the
  // config's family would silently render the wrong face — the exact
  // failure the fonts.ts gate exists to prevent.
  fontCss: string,
): void {
  const c = ctx as Ctx;
  const scale = c.canvas.width / L.PAGE.w;
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.lineJoin = "round";
  c.lineCap = "round";
  // This backend owns text alignment: the plan's x/baseline are start-of-run
  // and alphabetic-baseline coordinates, so a caller-mutated ctx (canvas
  // contexts persist state between frames) must not be able to shift every
  // glyph.
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  // The PDF draws unkerned (pdf-lib emits no kerning) and the plan measures
  // unkerned to match (fonts.ts), so the preview must paint unkerned too, or
  // a kern-table family shows tighter on screen than it prints (#86).
  c.fontKerning = "none";

  // Plate background — mirrors buildArtPdf / buildMaskPdf.
  c.fillStyle = L.WHITE_HEX;
  c.fillRect(0, 0, L.PAGE.w, L.PAGE.h);
  const proof = mode === "art" ? assets.proof : undefined;
  const flags = mode === "art" ? assets.gamutFlags : undefined;
  const paint: Paint = (fill, layer) => {
    const color = ink(mode, fill, layer, proof);
    return proof?.flagged?.(fill) ? stripes(c, color, scale) : color;
  };
  const bitmapOf = (asset: string) => assets.images?.[asset] ?? null;
  const proofImages = mode === "art" ? assets.proofImages : undefined;
  const hasMask = plan.some((r) => r.kind === "page" && r.role === "mask" && bitmapOf(r.asset));
  if (mode === "mask" && !hasMask) {
    // No mask loaded: flood white ink ("print as a white label"); metallic
    // elements knock back out on top.
    c.fillStyle = L.MASK_BLUE_HEX;
    c.fillRect(0, 0, L.PAGE.w, L.PAGE.h);
  }

  c.translate(L.BLEED_SHIFT, L.BLEED_SHIFT);

  // One copy per device pixel: this plate knows its own density, and
  // bridgeOffsets floors the request at the print bound so a dense raster
  // still samples the way the PDF it has to match does.
  const ring: Ring = (w) => bridgeOffsets(w, 1 / scale);

  for (const r of plan) {
    if (r.kind === "text") drawText(c, r, fontCss, ring, paint);
    else if (r.kind === "paths") {
      c.save();
      c.translate(r.x, r.y);
      const paths = path2ds(r.paths);
      // Every stroke path before any fill — the laurel-branch rule. Unlike
      // pdf-lib's stroked drawSvgPath (whose one op fills AND strokes), the
      // stroke pass only strokes: the fill pass below repaints every
      // interior anyway, so a stroke-colored fill here would be dead paint.
      // No cavity bridge here, unlike drawText: the laurel's stroke measured
      // clean against the PDF (0 stray pixels over its whole crop) — its leaf
      // tips never fold the stroke over itself. Re-measure with strokecap
      // before assuming otherwise.
      if (r.stroke) {
        c.strokeStyle = paint(r.stroke.fill, r.stroke.layer);
        c.lineWidth = 2 * r.stroke.w;
        for (const p of paths) c.stroke(p);
      }
      c.fillStyle = paint(r.fill, r.layer);
      for (const p of paths) c.fill(p);
      c.restore();
    } else if (r.kind === "page") {
      // Page art (the texture on the art plate, the mask on the mask plate)
      // at planLayers' cover-fit rect, in PAGE space — outside the bleed
      // shift, like the PDF's withoutBleedShift — composited from the cached
      // pageLayer rather than resampled per repaint.
      const bmp = pageDrawsOn(r, mode) ? (proofImages?.[r.asset] ?? bitmapOf(r.asset)) : null;
      if (!bmp) continue;
      c.save();
      if (typeof document === "undefined") {
        // No DOM to hold a cached layer (Node: vitest's fake contexts, and
        // nothing rasterizes there) — draw the bitmap directly.
        c.translate(-L.BLEED_SHIFT, -L.BLEED_SHIFT);
        c.drawImage(bmp, r.x, r.y, r.w, r.h);
      } else {
        // The layer is already at plate resolution in PAGE space: blit 1:1.
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.drawImage(pageLayer(bmp, r, c.canvas.width, c.canvas.height), 0, 0);
      }
      c.restore();
      const flagged = flags?.[r.asset];
      if (flagged) {
        c.save();
        c.translate(-L.BLEED_SHIFT, -L.BLEED_SHIFT);
        stripeOver(c, flagged, r.x, r.y, r.w, r.h);
        c.restore();
      }
    } else if (r.kind === "image") {
      // The plan places this rect from a stored aspect alone before its
      // bytes ever loaded, or when it never had any — so a missing bitmap
      // stays a quiet no-op on EITHER plate, matching the plan's own
      // missing-asset contract: no asset means no ink and no mask footprint.
      if (!r.asset) continue;
      const original = bitmapOf(r.asset);
      if (!original) continue;
      // Raster art prints on white ink: the mask paints the original alpha
      // blue. Tinted art needs only that same alpha, not proofed RGB pixels.
      let bmp: CanvasImageSource = original;
      if (mode === "mask") bmp = tinted(original as ImageBitmap, L.MASK_BLUE_HEX, mode);
      else if (r.tint) bmp = tinted(original as ImageBitmap, proof?.color(r.tint, true) ?? L.cssFill(r.tint), mode);
      else bmp = proofImages?.[r.asset] ?? original;
      c.drawImage(bmp, r.x, r.y, r.w, r.h);
      // A flagged tint stripes the art's whole footprint; otherwise its
      // out-of-gamut pixels, if any.
      const flagged = r.tint ? proof?.flagged?.(r.tint, true) && original : flags?.[r.asset];
      if (flagged) stripeOver(c, flagged, r.x, r.y, r.w, r.h);
    } else drawBarcode(c, r, fontCss, ring, paint);
  }
}

/** This plate's bridge ring for a stroke of width `w`: where to stamp the
 *  filled copies that close the cavities Skia's stroker leaves. Handed down
 *  from drawPlate so the sampling policy — one copy per device pixel, which
 *  bridgeOffsets floors at the print bound — is stated once per plate rather
 *  than at each painter. */
type Ring = (w: number) => { dx: number; dy: number }[];

function drawText(ctx: Ctx, r: PlacedText, fontCss: string, ring: Ring, ink: Paint) {
  ctx.font = `${FACE_WEIGHT[r.face]} ${r.size}px ${r.fontFamily ? labelFontCss(r.fontFamily) : fontCss}`;
  // Tracking in points: under the pt-scaled transform, user-space px ARE
  // points. Canvas letterSpacing also gaps after the final glyph, but that
  // is advance, not ink — run positions come from the plan, so it cannot
  // shift anything.
  ctx.letterSpacing = `${r.tracking}px`;
  // Engines without letterSpacing ignore the assignment above, so tracked
  // runs are laid out by hand: one glyph per call, advancing by the glyph's
  // own measured width plus the tracking — all in user-space px, which the
  // pt-scaled transform makes scale-free. Per-glyph advances are unkerned,
  // like every other path here (drawPlate sets fontKerning "none"). The
  // glyphs are PLACED once per run, not per paint: a stroked run paints the
  // text up to 66 times (the bridge ring, the stroke, the ink), and measuring
  // every glyph for each of those was the whole cost of this path on the
  // engines stuck with it. Null means the engine can place the run itself.
  let x = 0;
  const placed = !CANVAS_LETTER_SPACING && r.tracking
    ? [...r.text].map((ch) => {
        const at = { ch, x };
        x += ctx.measureText(ch).width + r.tracking;
        return at;
      })
    : null;
  const paint = (method: "fillText" | "strokeText", dx = 0, dy = 0) => {
    if (!placed) return ctx[method](r.text, dx, dy);
    for (const p of placed) ctx[method](p.ch, dx + p.x, dy);
  };
  ctx.save();
  ctx.translate(r.x, r.y);
  if (r.rotated) ctx.rotate(-Math.PI / 2); // y-down CCW = PDF's degrees(90)
  if (r.stroke) {
    const strokeInk = ink(r.stroke.fill, r.stroke.layer);
    // Bridge the cavities first, in the stroke's own ink, then stroke over
    // them: the copies sit inside the true envelope, so the stroke keeps the
    // outer edge.
    ctx.fillStyle = ctx.strokeStyle = strokeInk;
    for (const { dx, dy } of ring(r.stroke.w)) paint("fillText", dx, dy);
    ctx.lineWidth = 2 * r.stroke.w; // outer half is the w-wide stroke; fill covers the inner
    paint("strokeText");
  }
  ctx.fillStyle = ink(r.fill, r.layer);
  paint("fillText");
  ctx.restore();
  ctx.letterSpacing = "0px";
}

/** Both plates of the barcode — the same paint logic as pdf/build.ts's
 *  drawBarcode, from the same item. */
function drawBarcode(ctx: Ctx, item: PlacedBarcode, fontCss: string, ring: Ring, ink: Paint) {
  const digit = (
    d: { text: string; x: number; y: number; w: number },
    paint: "fill" | "stroke",
    bridge: { dx: number; dy: number }[] = [],
  ) => {
    ctx.save();
    // Rotated (the template): quarter-turn about the baseline point, glyph
    // grows back toward the bars. Upright (every custom barcode layer, Task
    // 3): ordinary horizontal text — translate to the run's left edge (the
    // plan hands back the run's CENTER, see PlacedBarcode's own doc) and
    // skip the rotation. digitStartX picks between the two.
    ctx.translate(digitStartX(d, item.rotated), d.y);
    if (item.rotated) ctx.rotate(-Math.PI / 2);
    if (paint === "fill") ctx.fillText(d.text, 0, 0);
    else {
      // Digits are the same tiny-feature case drawText bridges — 0, 6, 8 and
      // 9 all have counters a wide halo folds over. The copies are stroke-
      // colored and belong to this stroke pass, so they stay ahead of every
      // fill below (the module-width rule).
      for (const { dx, dy } of bridge) ctx.fillText(d.text, dx, dy);
      ctx.strokeText(d.text, 0, 0); // ink pass repaints the glyph body
    }
    ctx.restore();
  };
  ctx.font = `${FACE_WEIGHT.regular} ${item.textSize}px ${fontCss}`;
  ctx.letterSpacing = "0px";

  // Same bars and digit glyphs as the PDF. Mask mode only swaps plate
  // colours, so the preview's white-ink shape matches the stroke.
  const bars = item.geo.bars;
  const strokeInk = ink(item.stroke, item.strokeLayer);
  const fillInk = ink(item.fill, item.fillLayer);
  if (item.S > 0 && item.stroke !== "none") {
    // Halo only: the ink pass below repaints every bar body and digit, so
    // this pass strokes without filling (dead paint otherwise).
    // One ink for both: the digits' bridge copies FILL in the stroke colour.
    ctx.fillStyle = ctx.strokeStyle = strokeInk;
    ctx.lineWidth = 2 * item.S;
    // EVERY stroke shape before ANY fill — interleaving distorts module
    // widths until the code stops decoding (see pdf/build.ts).
    for (const b of bars) ctx.strokeRect(b.x, b.yTop, b.w, b.h);
    // One ring for the whole barcode: every digit strokes at the same width.
    const bridge = ring(item.S);
    for (const d of item.digits) digit(d, "stroke", bridge);
  }
  ctx.fillStyle = fillInk;
  for (const b of bars) ctx.fillRect(b.x, b.yTop, b.w, b.h);
  for (const d of item.digits) digit(d, "fill");
}
