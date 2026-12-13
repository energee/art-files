// The Node-safe font names draw.ts needs live in fontCatalog, not in the
// ?url-importing fonts.ts, so a browser-only bundle can import draw.ts.
import { describe, expect, it } from "vitest";
import { FACE_WEIGHT, labelFontCss } from "../src/fontCatalog";

describe("fontCatalog font names", () => {
  it("names a bundled family's CSS font-family", () => {
    expect(labelFontCss("barlow-condensed")).toBe("LabelFont-barlow-condensed");
  });

  it("makes an imported id a valid CSS identifier", () => {
    expect(labelFontCss("imported:abc123")).toBe("LabelFont-imported-abc123");
  });

  it("maps each face to its CSS weight", () => {
    expect(FACE_WEIGHT).toEqual({ regular: 400, semibold: 600, bold: 700 });
    expect(FACE_WEIGHT.semibold).toBe(600);
  });
});
