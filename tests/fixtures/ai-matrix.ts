import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { FONT_FAMILIES } from "../../src/fontCatalog";
import { PAGE, withGeometry, type Geometry } from "../../src/layout";
import { svgAspect } from "../../src/logo";
import { unpackMaster } from "../../src/model/files";
import type { Layer, TextLayer } from "../../src/model/layers";
import { resolveLayers } from "../../src/model/resolveLayers";
import { pdfMeasureFace, type Assets } from "../../src/pdf/build";
import type { Face } from "../../src/plan";
import { planLayers, type PlacedLayer } from "../../src/planLayers";
import { assets } from "../fixtures";
import { LOGO_ASSET } from "./lolevMaster";

const file = unpackMaster(readFileSync(new URL("../../masters/lolev.master", import.meta.url)));
const logo = new TextDecoder().decode(file.assets.customImages![LOGO_ASSET].bytes);
const barlow = (face: Face) => readFileSync(new URL(`../../src/assets/fonts/${FONT_FAMILIES["barlow-condensed"].files[face]}`, import.meta.url));
const fontFamilies = {
  poppins: assets.fonts,
  "barlow-condensed": { regular: barlow("regular"), semibold: barlow("semibold"), bold: barlow("bold") },
};
const measure = await pdfMeasureFace(fontFamilies, "poppins");

export interface AiFixture { items: PlacedLayer[]; input: Assets }

// The reversed middle contour cuts a hole. The island and the Q/T wave
// should survive fitting, while none of the 1000-point definitions should.
const hidden = '<path d="M0 0H1000V1000H0Z"/>';
const emblem = `<svg viewBox="0 0 100 100">
  <defs>${hidden}</defs><mask>${hidden}</mask><clipPath>${hidden}</clipPath><!--${hidden}-->
  <g transform="translate(15,10) scale(2,1)">
    <path d="M0 0H40V60H0Z M5 10V50H35V10Z M15 20H25V40H15Z"/>
    <path d="M0 80 Q10 60 20 80 T40 80 L40 100 H0Z"/>
  </g></svg>`;

export function vectorFixture(geometry?: Geometry): AiFixture {
  const style = { fill: "#124488", layer: "metallic", stroke: "#000000", strokeWidth: 7, strokeLayer: "white" } as const;
  const text = (id: string, y: number, line: string, options: Partial<TextLayer>): TextLayer => ({
    kind: "text", id, name: id, enabled: true, x: 24, y, anchor: "left", width: 270, align: "left", size: 18,
    style, lines: [{ text: line, ...style }], ...options,
  });
  const layers: Layer[] = [
    text("left", 16, "AVATAR **WAVE** _TOWER_", {}),
    text("center", 50, "office B8 Café", { fontFamily: "barlow-condensed", align: "center", faces: { base: "bold", bold: "bold" } }),
    text("right", 84, "Été WAVE TOWER", { align: "right", style: { ...style, letterSpacing: 0.65 } }),
    text("wrap", 120, "Café AVATAR WAVE TOWER office more text", { size: 13, width: 150, align: "justify" }),
    text("rotated", 18, "office WAVE TOWER", { x: 312, fontFamily: "barlow-condensed", rotation: 90, width: 192,
      style: { ...style, letterSpacing: 0.5 } }),
    { kind: "image", id: "mark", name: "Mark", asset: "mark", enabled: true, anchor: "left", x: 220, y: 120, w: 80, h: 100,
      style: { ...style, fill: "cmyk(20,40,60,0)" } },
  ];
  const custom = { mark: { aspect: svgAspect(emblem), art: { kind: "svg" as const, svg: emblem } } };
  const plan = () => planLayers(layers, measure, { custom }, { output: true });
  return { items: geometry ? withGeometry(geometry, plan) : plan(), input: { ...assets, fontFamilies, geometry, cmyk: true } };
}

function bands(alpha: boolean) {
  const png = new PNG({ width: 3, height: 1 });
  for (let i = 0; i < 3; i++) png.data.set([255, 0, 0, alpha ? [0, 128, 255][i] : 255], i * 4);
  return { kind: "png" as const, bytes: PNG.sync.write(png) };
}

export function shippedFixture(collab: boolean, hideLogo = false): AiFixture {
  const result = resolveLayers(file.master, collab ? ["collab"] : [], {
    name: "Lupula", abv: "6", styleLine: "India Pale Ale", collabLeft: "alpha", collabCenter: "opaque",
  }, hideLogo ? { logo: { enabled: false } } : {});
  if (Object.keys(result.errors).length) throw new Error(JSON.stringify(result.errors));
  const custom = {
    [LOGO_ASSET]: { aspect: svgAspect(logo), art: { kind: "svg" as const, svg: logo } },
    alpha: { aspect: 3 }, opaque: { aspect: 3 },
  };
  return {
    items: planLayers(result.layers, measure, { custom }, { output: true }),
    input: { ...assets, images: { alpha: bands(true), opaque: bands(false) } },
  };
}

/** Five tint columns. Rows: opaque; half on bare/white; transparent on bare/white.
 *  Two red images near the left of the fourth row sit over bare stock. */
export function maskFixture(): AiFixture {
  const mask = new PNG({ width: 5, height: 5 });
  for (const [y, alpha] of [255, 128, 128, 0, 0].entries())
    for (const [x, red] of [255, 191, 127, 64, 0].entries())
      mask.data.set([red, red, 255, alpha], (y * 5 + x) * 4);
  const items: PlacedLayer[] = [
    ...[2, 4].map((row): PlacedLayer => ({
      kind: "paths", id: `white-${row}`, x: 0, y: row * PAGE.h / 5,
      paths: [`M0 0H${PAGE.w}V${PAGE.h / 5}H0Z`], fill: "#ffffff", layer: "white", stroke: null,
    })),
    { kind: "page", id: "mask", role: "mask", asset: "mask", x: 0, y: 0, w: PAGE.w, h: PAGE.h },
    { kind: "image", id: "alpha", asset: "alpha", x: 24, y: 226, w: 72, h: 24 },
    { kind: "image", id: "opaque", asset: "opaque", x: 126, y: 226, w: 72, h: 24 },
  ];
  return { items, input: {
    ...assets, images: { mask: { kind: "png", bytes: PNG.sync.write(mask) }, alpha: bands(true), opaque: bands(false) },
    maskPixels: { data: new Uint8ClampedArray(mask.data), width: mask.width, height: mask.height },
  } };
}
