import { describe, expect, it } from "vitest";
import { rotatedRuns, justifiedRotatedRuns, type MeasureFace } from "../src/plan";

// Deterministic fake metrics: 0.5pt per char per size unit, bold faces 10% wider.
const m: MeasureFace = (text, size, face) =>
  text.length * size * 0.5 * (face === "regular" ? 1 : 1.1);

describe("rotatedRuns", () => {
  it("advances along -y from yStart, reading bottom-to-top", () => {
    const runs = rotatedRuns("storeCold", { fill: "#C8A951", layer: "metallic" },
      "STORE **COLD**", m, { x: 500, yStart: 300, size: 6, base: "semibold" });
    // Without boldFace, marked runs keep the explicitly chosen base face.
    expect(runs.map((r) => [r.text, r.face])).toEqual([["STORE ", "semibold"], ["COLD", "semibold"]]);
    expect(runs[0]).toMatchObject({ x: 500, y: 300, rotated: true });
    expect(runs[1].y).toBeCloseTo(300 - runs[0].w);
  });

  it("steps **bold** runs up to boldFace when given", () => {
    const runs = rotatedRuns("handleAddress", { fill: "#C8A951", layer: "metallic" },
      "@LOLEV **BEER**", m, { x: 500, yStart: 300, size: 6, base: "semibold", boldFace: "bold" });
    expect(runs.map((r) => [r.text, r.face])).toEqual([["@LOLEV ", "semibold"], ["BEER", "bold"]]);
  });
});

describe("justifiedRotatedRuns", () => {
  it("stretches inter-word gaps so the span is exactly maxLen", () => {
    const runs = justifiedRotatedRuns("warning", { fill: "none", layer: "metallic" },
      "AB CD EF", m, { x: 520, yStart: 300, size: 5, maxLen: 100, base: "regular" });
    expect(runs).toHaveLength(3);
    expect(runs[0].y).toBe(300);
    const last = runs[runs.length - 1];
    expect(last.y - last.w).toBeCloseTo(200);
  });

  it("a bold span across words bolds each word, no literal markers (#89)", () => {
    const runs = justifiedRotatedRuns("warning", { fill: "none", layer: "metallic" },
      "**GOVERNMENT WARNING:** (1) text", m, { x: 520, yStart: 300, size: 5, maxLen: 200, base: "regular", boldFace: "bold" });
    expect(runs.map((r) => [r.text, r.face])).toEqual([
      ["GOVERNMENT", "bold"], ["WARNING:", "bold"], ["(1)", "regular"], ["text", "regular"],
    ]);
    const last = runs[runs.length - 1];
    expect(last.y - last.w).toBeCloseTo(100);
  });

  it("a single word keeps its natural length (no gap to stretch)", () => {
    const runs = justifiedRotatedRuns("warning", { fill: "none", layer: "metallic" },
      "ALCOHOL", m, { x: 520, yStart: 300, size: 5, maxLen: 100, base: "regular" });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ text: "ALCOHOL", x: 520, y: 300, w: 17.5, rotated: true });
  });
});
