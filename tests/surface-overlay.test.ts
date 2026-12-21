import { expect, it, vi } from "vitest";
import type { Projection } from "../src/surface";
import { surfaceFrame, surfaceLine } from "../src/components/surfaceOverlayGeometry";

it("follows the curved edge on the requested copy in viewport coordinates", () => {
  const projection: Projection = {
    copies: 4,
    project: (x, y, copy) => ({ x: x + 37 + copy * 100, y: y + 59 + x * x }),
    pick: vi.fn(),
    drag: vi.fn(),
  };
  expect(surfaceLine(projection, 2, { x: 0, y: 0 }, { x: 16, y: 0 }, { x: 37, y: 59 }))
    .toBe("M200,0L208,64L216,256");
});

it("never joins across occlusion and restores the edge after it becomes visible", () => {
  let occluded = true;
  const projection: Projection = {
    copies: 1,
    project: (x, y) => occluded && x === 8 ? null : { x, y },
    pick: vi.fn(),
    drag: vi.fn(),
  };
  const box = { x: 0, y: 0, w: 24, h: 8 };
  const origin = { x: 0, y: 0 };
  const hidden = surfaceFrame(projection, 0, box, origin);
  expect(hidden).toContain("M0,0M16,0L24,0");
  expect(hidden).toContain("L16,8M0,8");
  occluded = false;
  const visible = surfaceFrame(projection, 0, box, origin);
  expect(visible).toContain("M0,0L8,0L16,0L24,0");
  expect(visible).toContain("L16,8L8,8L0,8");
});
