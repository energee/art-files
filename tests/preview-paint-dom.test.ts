// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchPreviewPaint } from "../src/components/previewPaint";

let hidden: boolean;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let stop: (() => void) | undefined;

beforeEach(() => {
  hidden = false;
  frames = new Map();
  nextFrame = 0;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("paints hidden document changes without waiting for a suspended animation frame", () => {
  hidden = true;
  let pixels = "stale document";
  stop = watchPreviewPaint(() => { pixels = "current document"; }, []);
  expect(pixels).toBe("current document");
  expect(frames.size).toBe(0);
});

it("rebuilds blank pixels on return even if an already queued frame never runs", () => {
  const paint = vi.fn();
  stop = watchPreviewPaint(paint, []);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(paint).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(paint).toHaveBeenCalledTimes(2);
  expect(frames.size).toBe(0);
});

it("repaints an unchanged source after backing-store loss and history restoration", () => {
  const canvas = document.createElement("canvas");
  let pixels = "blank";
  stop = watchPreviewPaint(() => { pixels = "art"; }, [canvas]);
  canvas.dispatchEvent(new Event("contextrestored"));
  expect(pixels).toBe("art");
  pixels = "blank";
  window.dispatchEvent(new Event("pageshow"));
  expect(pixels).toBe("art");
});

it("drops stale document work and recovery listeners when the source is replaced", () => {
  const oldPaint = vi.fn();
  const canvas = document.createElement("canvas");
  const dispose = watchPreviewPaint(oldPaint, [canvas]);
  dispose();
  const currentPaint = vi.fn();
  stop = watchPreviewPaint(currentPaint, [canvas]);
  document.dispatchEvent(new Event("visibilitychange"));
  canvas.dispatchEvent(new Event("contextrestored"));
  expect(oldPaint).not.toHaveBeenCalled();
  expect(currentPaint).toHaveBeenCalledTimes(2);
});
