import { beforeEach, expect, it, vi } from "vitest";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { LabelTextures } from "../src/three/labelTextures";

const cache = vi.hoisted(() => ({ key: vi.fn(), read: vi.fn(), save: vi.fn() }));
const paint = vi.hoisted(() => vi.fn());
vi.mock("../src/three/previewCache", () => ({ previewKey: cache.key, readPreview: cache.read, savePreview: cache.save }));
vi.mock("../src/three/plateWorker", () => ({ paintInWorker: paint }));
import { refinePreview } from "../src/three/previewDetail";

beforeEach(() => {
  cache.key.mockReset().mockResolvedValue("preview");
  cache.read.mockReset().mockResolvedValue(null);
  cache.save.mockReset();
  paint.mockReset().mockResolvedValue(null);
});

it.each(["cache", "worker"] as const)("releases a late %s result when document switching cancels refinement", async (stage) => {
  const controller = new AbortController();
  const art = { width: 256, height: 160 } as HTMLCanvasElement;
  const mask = { width: 256, height: 160 } as HTMLCanvasElement;
  const complete = async () => {
    controller.abort();
    return { art, mask };
  };
  if (stage === "cache") cache.read.mockImplementationOnce(complete);
  else paint.mockImplementationOnce(complete);
  const finish = vi.fn();
  const detail: NonNullable<LabelTextures["detail"]> = { plan: [], width: 256, height: 160, finish };
  const source: CanvasRenderSource = { m: () => 0, planAssets: {}, drawAssets: {}, skip: new Set(), fontCss: "sans-serif" };
  const apply = vi.fn();
  await refinePreview(detail, source, true, controller.signal, apply);
  expect([art.width * art.height, mask.width * mask.height]).toEqual([0, 0]);
  expect(finish).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  expect(cache.save).not.toHaveBeenCalled();
  if (stage === "cache") expect(paint).not.toHaveBeenCalled();
});
