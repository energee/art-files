// icons.test.tsx — the app's own glyphs and the one layer-to-icon map
// (src/components/icons.tsx). Rendered to a string, so no DOM environment.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Barcode, Image, QrCode, Type } from "lucide-react";
import { describe, expect, it } from "vitest";
import { Can, FourPack, HandMetal, MetalMask, Texture, WhiteInk, layerIcon } from "../src/components/icons";
import type { Layer } from "../src/model/layers";

const layer = (kind: Layer["kind"], role?: "background" | "mask" | "art") => ({ kind, role }) as Layer;

describe("layerIcon", () => {
  it("gives the two page-art layers their own glyphs", () => {
    expect(layerIcon(layer("image", "mask"))).toBe(MetalMask);
    expect(layerIcon(layer("image", "background"))).toBe(Texture);
  });

  it("uses the Lucide kind icon for every other layer", () => {
    expect(layerIcon(layer("image", "art"))).toBe(Image);
    expect(layerIcon(layer("image"))).toBe(Image);
    expect(layerIcon(layer("text"))).toBe(Type);
    expect(layerIcon(layer("barcode"))).toBe(Barcode);
    expect(layerIcon(layer("qr"))).toBe(QrCode);
  });
});

describe("glyphs", () => {
  it.each([
    ["HandMetal", HandMetal], ["WhiteInk", WhiteInk], ["MetalMask", MetalMask],
    ["Texture", Texture], ["Can", Can], ["FourPack", FourPack],
  ])("%s is decorative, takes a class, and is drawn at the shared stroke weight", (_name, Glyph) => {
    const html = renderToStaticMarkup(createElement(Glyph, { className: "size-4" }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="size-4"');
    expect(html).toContain('stroke-width="1.5"');
  });
});
