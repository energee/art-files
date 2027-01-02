// tracking.test.ts — per-element letter-spacing (Style.letterSpacing). The
// value is authored in PDF points and has to mean the same thing in four
// places: the width every renderer centres and justifies against, the hit
// box the preview draws, the PDF text-state operator that actually spaces
// the glyphs, and migration of older labels. One file, because
// the whole point of the feature is that those four cannot disagree.
import { describe, expect, it } from "vitest";
import { buildArtPdf, buildMaskPdf } from "../src/pdf/build";
import { parseDescription } from "../src/description";
import { defaultConfig } from "../src/defaults";
import * as L from "./legacy/layout";
import { assets, boxOfLayer, contentStreamText, measure, configPlan, configLayers, planAssets } from "./fixtures";

/** Show-text operators in a content stream. A stroked line draws bridge
 *  copies plus its Tr-2 stroke pass under the fill copy, so it emits more of
 *  these than a bare one; that ratio is the stroke evidence a stream carries. */
const showOps = (s: string) => (s.match(/\bTj\b/g) ?? []).length;

describe("trackedWidth", () => {
  it("adds one gap per adjacent glyph pair, not one per glyph", () => {
    // "abcd" has 3 gaps; counting the trailing advance PDF's Tc also emits
    // would give 4 and push every centred line off-centre.
    expect(L.trackedWidth(100, "abcd", 2)).toBe(106);
  });

  it("is the plain measured width at zero tracking, and for a lone glyph", () => {
    expect(L.trackedWidth(100, "abcd")).toBe(100);
    expect(L.trackedWidth(100, "a", 2)).toBe(100);
    expect(L.trackedWidth(100, "", 2)).toBe(100);
  });
});

describe("letter-spacing in the config model", () => {
  it("carries the description block's spacing onto every parsed line", () => {
    const d = parseDescription("# HOPS\nCitra", {
      fill: L.GOLD, layer: "metallic", letterSpacing: 0.6,
    });
    expect(d.header!.letterSpacing).toBe(0.6);
    expect(d.lines[0].letterSpacing).toBe(0.6);
  });

  it("preserves a legacy name's letter spacing in the live print plan", async () => {
    const cfg = defaultConfig();
    cfg.beerName = "ALE";
    for (const spacing of [undefined, 0, 0.4]) {
      if (spacing === undefined) delete cfg.nameStyle.letterSpacing;
      else cfg.nameStyle.letterSpacing = spacing;
      const name = (await configPlan(cfg)).filter(item => item.id === "name");
      expect(name).toMatchObject([{ kind: "text", text: "ALE", tracking: spacing ?? 0 }]);
    }
  });
});

describe("hit boxes follow the tracked width", () => {
  it("widens a centred element by the gaps it gains, staying centred", () => {
    const cfg = defaultConfig();
    // The default name is blank (the renderer draws a placeholder), so give
    // the box real text to measure — gaps below count ITS glyphs.
    cfg.beerName = "LABRADORITE";
    const plain = boxOfLayer("name", configLayers(cfg), measure, planAssets)!;
    cfg.nameStyle.letterSpacing = 1.5;
    const tracked = boxOfLayer("name", configLayers(cfg), measure, planAssets)!;
    const gaps = cfg.beerName.length - 1;
    expect(tracked.w).toBeCloseTo(plain.w + 1.5 * gaps, 5);
    expect(tracked.x + tracked.w / 2).toBeCloseTo(L.NAME.cx, 5);
  });
});

describe("the art PDF's character-spacing operator", () => {
  it("emits Tc for a tracked element and clears it again", async () => {
    const cfg = defaultConfig();
    cfg.nameStyle.letterSpacing = 0.4;
    const name = (await configPlan(cfg)).filter(item => item.id === "name");
    const text = await contentStreamText(await buildArtPdf(name, assets));
    // A reset belonging to Info or another run cannot clear a leaked name state.
    expect(text.match(/[-.\d]+ Tc\b/g)).toEqual(["0.4 Tc", "0 Tc"]);
    expect(text.indexOf("0.4 Tc")).toBeLessThan(text.indexOf("Tj"));
    expect(text.lastIndexOf("Tj")).toBeLessThan(text.indexOf("0 Tc"));
  });

  it("emits no Tc at all when nothing is tracked", async () => {
    // Three elements ship tracked (Info 0.38pt, storeCold 1.25pt, the
    // warning -0.05pt), so clear them to get a genuinely untracked label —
    // the point of this test is that an element at 0 costs no operator, not
    // that the shipped defaults happen to be untracked.
    const cfg = defaultConfig();
    cfg.handleAddress.letterSpacing = 0;
    cfg.storeCold.letterSpacing = 0;
    cfg.warning.letterSpacing = 0;
    const text = await contentStreamText(await buildArtPdf(await configPlan(cfg), assets));
    expect(text).not.toMatch(/\bTc\b/);
  });

  it("ships the two tracked elements at their defaults", async () => {
    const text = await contentStreamText(await buildArtPdf(await configPlan(defaultConfig()), assets));
    expect(text).toContain("0.38 Tc"); // Info (handle / address)
    expect(text).toContain("1.25 Tc"); // store cold
  });
});

// Regression: the shipped black keyline on the rotated Info line. strokedText
// draws bridge copies and a Tr-2 stroke pass under the fill copy for each
// rotatedRuns run, so a stroked line emits more show-text operators than a
// bare one.
describe("the Info line's shipped keyline", () => {
  it("draws a stroke around Info in the art PDF", async () => {
    const stroked = await contentStreamText(await buildArtPdf(await configPlan(defaultConfig()), assets));
    const bare = defaultConfig();
    bare.handleAddress.stroke = "none";
    const plain = await contentStreamText(await buildArtPdf(await configPlan(bare), assets));
    expect(showOps(stroked)).toBeGreaterThan(showOps(plain));
  });
});

describe("the pdf.js text-stroke bridge", () => {
  it("scales its filled underlay from the live description stroke width", async () => {
    const narrow = defaultConfig();
    narrow.description = ".";
    narrow.descStyle.strokeWidth = 3;
    const wide = defaultConfig();
    wide.description = ".";
    wide.descStyle.strokeWidth = 15;

    const narrowOps = showOps(await contentStreamText(await buildArtPdf(await configPlan(narrow), assets)));
    const wideOps = showOps(await contentStreamText(await buildArtPdf(await configPlan(wide), assets)));
    expect(wideOps).toBeGreaterThan(narrowOps);
  });
});

// The shipped keyline is pure black. The barcode is the deliberate exception
// — its stroke is the white halo the scan contrast depends on.
describe("the shipped keyline colour", () => {
  const KEYLINED = [
    "nameStyle", "styleLine", "abvStyle", "descStyle", "wordmark", "volume", "handleAddress",
  ] as const;

  it("ships #000000 on every keylined element, QR included", () => {
    const cfg = defaultConfig();
    for (const k of KEYLINED) {
      expect([k, cfg[k].stroke, cfg[k].strokeWidth]).toEqual([k, "#000000", 15]);
    }
    expect([cfg.qrStroke, cfg.qrStrokeWidth]).toEqual(["#000000", 15]);
    // The barcode keeps its white halo.
    expect(cfg.barcodeStroke).toBe("#FFFFFF");
  });

  it("draws the volume's stroke in that black on the art plate", async () => {
    const volume = async (cfg: ReturnType<typeof defaultConfig>) => {
      const items = (await configPlan(cfg)).filter(item => item.id === "volume");
      return contentStreamText(await buildArtPdf(items, assets));
    };
    const text = await volume(defaultConfig());
    const bare = defaultConfig();
    bare.volume.stroke = "none";
    const plain = await volume(bare);
    expect(text).toMatch(/^0 G$/m);
    expect(plain).not.toMatch(/^0 G$/m);
    expect(showOps(text)).toBeGreaterThan(showOps(plain));
  });
});

// Mask strokes are independent of the fill layer and therefore add their own
// stroke-pass show-text operations whenever enabled.
describe("a stroke on the mask plate", () => {
  it("draws its footprint regardless of the element's fill layer", async () => {
    for (const layer of ["metallic", "white"] as const) {
      const stroked = defaultConfig();
      stroked.handleAddress.layer = layer;
      const bare = defaultConfig();
      bare.handleAddress.layer = layer;
      bare.handleAddress.stroke = "none";
      const withRing = await contentStreamText(await buildMaskPdf(await configPlan(stroked), assets));
      const without = await contentStreamText(await buildMaskPdf(await configPlan(bare), assets));
      expect(showOps(withRing)).toBeGreaterThan(showOps(without));
    }
  });
});
