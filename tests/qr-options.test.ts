import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import { qrPath, qrPaths, qrShapes } from "../src/qr";

describe("QR options", () => {
  it("defaults reproduce the legacy dots output exactly", () => {
    const legacy = qrPath(qrShapes("https://lolev.beer/beer/x"), 100);
    const opted = qrPath(qrShapes("https://lolev.beer/beer/x", { style: "dots", ecLevel: "L" }), 100);
    expect(opted).toBe(legacy);
  });
  it("square style emits module squares, not circles", () => {
    const s = qrShapes("test", { style: "square" });
    expect(s.squares!.length).toBeGreaterThan(0);
    expect(qrPath(s, 100)).not.toContain("a ");   // no arc commands
  });
  it("rounded style emits arcs on rects", () => {
    expect(qrPath(qrShapes("test", { style: "rounded" }), 100)).toContain("a ");
  });
  it("higher EC level reserves more capacity for the same byte payload", () => {
    // Thirty bytes fit a smaller symbol at L than at H. A four-byte payload
    // fits version 1 at both levels and cannot catch an ignored EC option.
    const payload = "abcdefghijklmnopqrstuvwxyz1234";
    const l = qrShapes(payload, { ecLevel: "L" }).count;
    const h = qrShapes(payload, { ecLevel: "H" }).count;
    expect(h).toBeGreaterThan(l);
  });
  it("empty data yields no modules instead of a code for a space (#72)", () => {
    for (const style of ["dots", "square", "rounded"] as const) {
      const s = qrShapes("", { style });
      expect(s.dots).toEqual([]);
      expect(s.finders).toEqual([]);
      expect(s.squares ?? []).toEqual([]);
      expect(qrPath(s, 100)).toBe("");
    }
  });
  it("memo distinguishes options", () => {
    const a = qrShapes("same", { style: "square" });
    const b = qrShapes("same", { style: "dots" });
    expect(a).not.toBe(b);
    expect(a.squares!.length).toBeGreaterThan(0);
    expect(a.dots).toEqual([]);
    expect(b.dots.length).toBeGreaterThan(0);
    expect(b.squares).toBeUndefined();
  });
  it("keeps two payloads at once, so two QR layers do not evict each other (#779)", () => {
    const a = qrShapes("A");
    qrShapes("B");
    expect(qrShapes("A")).toBe(a);
  });
});

/** Rasterize square-style shapes (plus a 4-module quiet zone) to RGBA and
 *  decode with jsQR — the same round trip a phone scanner makes. */
function decode(text: string): string | undefined {
  const s = qrShapes(text, { style: "square" });
  const px = 4;
  const quiet = 4;
  const side = (s.count + 2 * quiet) * px;
  const rgba = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const q of s.squares!) {
    const c0 = Math.round(q.x * s.count) + quiet;
    const r0 = Math.round(q.y * s.count) + quiet;
    for (let y = r0 * px; y < (r0 + 1) * px; y++) {
      for (let x = c0 * px; x < (c0 + 1) * px; x++) {
        const i = (y * side + x) * 4;
        rgba.fill(0, i, i + 3);
      }
    }
  }
  return jsQR(rgba, side, side)?.data;
}

describe("QR text encoding (#66)", () => {
  it.each(["https://lolev.beer/beer/x", "🍺 cheers", "Brewed in Kraków — €5", "Café"])(
    "scans back exactly: %s",
    (text) => expect(decode(text)).toBe(text),
  );
});

describe("QR capacity overflow (#71)", () => {
  it("throws a real Error naming the problem, not qrcode-generator's bare string", () => {
    const overflow = () => qrShapes("x".repeat(1300), { ecLevel: "H" });
    expect(overflow).toThrow(Error);
    expect(overflow).toThrow(/QR value is too long.*1300 bytes/);
    expect(qrShapes("x".repeat(1300), { ecLevel: "L" }).count).toBeGreaterThan(0);
  });

});

describe("qrPaths", () => {
  it("hands back the same array for the same shapes, size and grow", () => {
    const s = qrShapes("https://lolev.beer/beer/paths");
    expect(qrPaths(s, 59)).toBe(qrPaths(s, 59));
    expect(qrPaths(s, 59, 1)).toBe(qrPaths(s, 59, 1));
    expect(qrPaths(s, 59)).toEqual([qrPath(s, 59)]);
    expect(qrPaths(s, 60)).not.toBe(qrPaths(s, 59));
  });
  it("keeps only the live fill and stroke entries, so a resize drag does not pile up", () => {
    const s = qrShapes("https://lolev.beer/beer/drag");
    const start = qrPaths(s, 59);
    // Each drag step asks for a stroke and a fill at the new size.
    for (let size = 60; size < 70; size++) { qrPaths(s, size, 1); qrPaths(s, size); }
    expect(qrPaths(s, 59)).not.toBe(start);
    // A stroke-width change keeps the (still live) fill entry.
    const fill = qrPaths(s, 69);
    qrPaths(s, 69, 2);
    expect(qrPaths(s, 69)).toBe(fill);
  });
});
