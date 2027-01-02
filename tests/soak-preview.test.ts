import { afterEach, expect, it, vi } from "vitest";
// @ts-expect-error native monitor scripts are plain JavaScript
import { assertDistinctLabelPreview, assertFreshLabelFrame, assertLabelPreview, assertSoakDeadline, assertSoakVisibility, createSoakClock, waitForSoakPageVisibility, waitForSoakResponse } from "../scripts/soak-preview.mjs";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function preview() {
  const pixels = Array.from({ length: 17 }, (_, i) => [i * 11, 127, 255 - i * 11, 255]).flat();
  return { doc: "soak-1", hidden: false, visibility: "visible", canvas: 1, frame: 2, paintState: "painted", width: 1800, height: 1136, errors: [], pixels };
}

it("requires a visible completed paint separately from actual nonblank content", () => {
  const state = preview();
  expect(assertLabelPreview(state)).toBe(state);
  expect(() => assertLabelPreview({ ...state, hidden: true })).toThrow("not visible");
  expect(() => assertLabelPreview({ ...state, paintState: "pending" })).toThrow("successful current paint");
  expect(() => assertLabelPreview({ ...state, frame: 0 })).toThrow("successful current paint");
  expect(() => assertLabelPreview({ ...state, doc: null })).toThrow("unique active fixture tab");
  expect(() => assertLabelPreview({ ...state, errors: ["Paint failed"] })).toThrow("Paint failed");
});

it("rejects transparent centers and opaque blank canvases rather than trusting frame metadata", () => {
  const state = preview();
  const transparent = state.pixels.slice();
  transparent[3] = 0;
  expect(() => assertLabelPreview({ ...state, pixels: transparent })).toThrow("center is transparent");
  const blank = Array.from({ length: 17 }, () => [255, 255, 255, 255]).flat();
  expect(() => assertLabelPreview({ ...state, pixels: blank })).toThrow("blank");
});

it("rejects a stale document with plausible opaque art and successful frame metadata", () => {
  const baseline = preview();
  const state = preview();
  state.pixels[16] ^= 64;
  expect(() => assertLabelPreview(state, baseline)).toThrow("pixels differ");
  expect(() => assertLabelPreview({ ...baseline, width: 1801 }, baseline)).toThrow("pixels differ");
});

it("rejects the previous tab's art even on a fixture's first observed preview", () => {
  const baselines = new Map([["soak-1", preview()]]);
  expect(() => assertDistinctLabelPreview(preview(), baselines, "soak-2")).toThrow("repeats soak-1's artwork");
  assertDistinctLabelPreview(preview(), baselines, "soak-1");
  const different = preview();
  different.pixels[0] ^= 64;
  assertDistinctLabelPreview(different, baselines, "soak-2");
});

it("requires a real repaint on the same canvas, but permits a newly mounted painted canvas", () => {
  const before = preview();
  expect(() => assertFreshLabelFrame({ ...before }, before)).toThrow("did not repaint");
  expect(() => assertFreshLabelFrame({ ...before, doc: "soak-2", frame: 3 }, before)).toThrow("Active label changed");
  assertFreshLabelFrame({ ...before, frame: 3 }, before);
  assertFreshLabelFrame({ ...before, canvas: 2, frame: 1 }, before);
});

it("bounds a native callback that never produces a result without resetting the condition deadline", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const read = vi.fn(async () => undefined);
  const result = waitForSoakResponse(read, async () => {}, 250, "hidden frame");
  const rejected = expect(result).rejects.toThrow("Timed out: hidden frame");
  await vi.advanceTimersByTimeAsync(250);
  await rejected;
  expect(Date.now()).toBe(250);
  expect(read).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects late native success and preserves the result for failure evidence", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const lateResult = { result: true };
  let retained = lateResult;
  const result = waitForSoakResponse(async () => {
    vi.setSystemTime(131);
    return retained;
  }, async () => {}, 100, "pixel readback").then(() => {
    retained = { result: false };
  });
  const rejected = expect(result).rejects.toThrow("Timed out: pixel readback");
  await rejected;
  expect(retained).toBe(lateResult);
});

it("stops polling immediately on a native process fault rather than waiting for another operation", async () => {
  const read = vi.fn(async () => undefined);
  await expect(waitForSoakResponse(read, async () => { throw Error("WebContent terminated"); }, Date.now() + 1000, "frame"))
    .rejects.toThrow("WebContent terminated");
  expect(read).not.toHaveBeenCalled();
});

it("counts only native system suspension, not a long awake renderer or host stall", () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 1000, continuousMs: 5000 });
  expect(clock.observe({ activeMs: 1100, continuousMs: 3_605_100 }))
    .toMatchObject({ suspensionMs: 3_600_000, suspendedSeconds: 3600, suspensions: 1, usableMs: 1100, displayOffSeconds: 0 });
  expect(clock.observe({ activeMs: 91_100, continuousMs: 3_695_100 }))
    .toMatchObject({ suspensionMs: 0, suspendedSeconds: 3600, suspensions: 1, usableMs: 91_100, displayOffSeconds: 0 });
});

it("fails rather than silently forgiving an invalid native clock", () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 1000, continuousMs: 5000 });
  expect(() => clock.observe({ activeMs: 999, continuousMs: 5001 })).toThrow("backwards");
  expect(() => clock.observe({ activeMs: NaN, continuousMs: 5001 })).toThrow("Invalid native");
  expect(() => clock.observe({ activeMs: 2000, continuousMs: 7000, uncertaintyMs: 1000 })).toThrow("preempted");
});

it("permits a response after measured system sleep without extending its awake deadline", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const clock = createSoakClock();
  let activeMs = 0;
  clock.observe({ activeMs, continuousMs: 0 });
  const read = vi.fn(async () => ({ result: true }));
  const response = await waitForSoakResponse(read, async () => {
    vi.setSystemTime(3_600_025);
    activeMs = 25;
    expect(clock.observe({ activeMs, continuousMs: 3_600_025 }).suspendedSeconds).toBe(3600);
  }, 100, "after sleep", async () => activeMs);
  expect(response).toEqual({ result: true });
  expect(read).toHaveBeenCalledOnce();
});

it("still rejects a hung callback whose awake deadline elapsed during a suspension", async () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 0, continuousMs: 0 });
  let activeMs = 0;
  const read = vi.fn(async () => ({ result: true }));
  await expect(waitForSoakResponse(read, async () => {
    activeMs = 101;
    clock.observe({ activeMs, continuousMs: 3_600_101 });
  }, 100, "hung after sleep", () => activeMs)).rejects.toMatchObject({ code: "SOAK_TIMEOUT" });
  expect(read).not.toHaveBeenCalled();
});

it("rejects a response when an asynchronous native clock sample crosses its awake deadline", async () => {
  const now = vi.fn()
    .mockResolvedValueOnce(99)
    .mockResolvedValueOnce(101);
  await expect(waitForSoakResponse(async () => ({ result: true }), async () => {}, 100, "late native response", now))
    .rejects.toMatchObject({ code: "SOAK_TIMEOUT" });
});

it("rejects hidden, occluded and sleeping displays separately from renderer hangs", () => {
  assertSoakVisibility({ visible: true, occluded: false, displayAsleep: false }, "quiet host");
  assertSoakVisibility({ hidden: false, visibility: "visible" }, "page");
  for (const state of [
    { visible: false }, { occluded: true }, { displayAsleep: true },
    { hidden: true, visibility: "hidden" },
  ]) {
    expect(() => assertSoakVisibility(state, "quiet host")).toThrowError(expect.objectContaining({
      code: "SOAK_VISIBILITY", message: expect.stringContaining("Visibility unavailable"),
    }));
  }
  const clock = createSoakClock();
  clock.observe({ activeMs: 0, continuousMs: 0 });
  expect(clock.observe({ activeMs: 90_000, continuousMs: 90_000 }).suspendedSeconds).toBe(0);
});

it("excludes display-only sleep and overlapping system sleep exactly once from usable runtime", () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 1000, continuousMs: 5000, displayOffActiveMs: 0, displaySleeps: 0 });
  expect(clock.observe({ activeMs: 2000, continuousMs: 6000, displayOffActiveMs: 0, displaySleeps: 1, displayAsleep: 1 }))
    .toMatchObject({ usableMs: 2000, displayAsleep: true, displayOffSeconds: 0, suspendedSeconds: 0 });
  expect(clock.observe({ activeMs: 12_000, continuousMs: 3_616_000, displayOffActiveMs: 10_000, displaySleeps: 1, displayAsleep: 1 }))
    .toMatchObject({ usableMs: 2000, displayOffSeconds: 10, suspendedSeconds: 3600, suspensions: 1 });
  const resumed = clock.observe({ activeMs: 12_025, continuousMs: 3_616_025, displayOffActiveMs: 10_025, displaySleeps: 1 });
  expect(resumed).toMatchObject({ usableMs: 2000, displayWoke: true, displayAsleep: false, displayOffSeconds: 10.025, suspendedSeconds: 3600 });
  const working = clock.observe({ activeMs: 13_025, continuousMs: 3_617_025, displayOffActiveMs: 10_025, displaySleeps: 1 });
  expect(working).toMatchObject({ usableMs: 3000, displayWoke: false });
  // Continuous elapsed = usable elapsed + display-off awake + system sleep.
  expect((working.usableMs - 1000) / 1000 + working.displayOffSeconds + working.suspendedSeconds).toBe(3612.025);
});

it("detects an entire display sleep and wake between runner samples without treating it as system sleep", () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 0, continuousMs: 0, displayOffActiveMs: 0, displaySleeps: 0 });
  expect(clock.observe({ activeMs: 60_025, continuousMs: 60_025, displayOffActiveMs: 60_000, displaySleeps: 1 }))
    .toMatchObject({ usableMs: 25, displayWoke: true, displayAsleep: false, displayOffSeconds: 60, suspendedSeconds: 0 });
});

it("rejects invalid display evidence instead of forgiving elapsed awake deadlines", () => {
  const clock = createSoakClock();
  clock.observe({ activeMs: 0, continuousMs: 0 });
  expect(() => clock.observe({ activeMs: 100, continuousMs: 100, displayOffActiveMs: 101 })).toThrow("exceeds awake");
  expect(() => clock.observe({ activeMs: 100, continuousMs: 100, displayOffActiveMs: NaN })).toThrow("Invalid native");
  clock.observe({ activeMs: 100, continuousMs: 100, displayOffActiveMs: 50, displaySleeps: 1 });
  expect(() => clock.observe({ activeMs: 200, continuousMs: 200, displayOffActiveMs: 49, displaySleeps: 1 })).toThrow("backwards");
  expect(() => clock.observe({ activeMs: 200, continuousMs: 200, displayOffActiveMs: 50, displaySleeps: 0 })).toThrow("backwards");
});

it("retains a result if display sleep begins during its read and accepts it only after wake", async () => {
  vi.useFakeTimers();
  const clock = createSoakClock();
  let activeMs = 0, displayOffActiveMs = 0, displayAsleep = false;
  let sleepOnRead = true;
  clock.observe({ activeMs: 0, continuousMs: 0 });
  const read = vi.fn(async () => {
    if (sleepOnRead) {
      sleepOnRead = false;
      displayAsleep = true;
    }
    return { result: "single completed export" };
  });
  const pending = waitForSoakResponse(read, async () => {}, 100, "export", async () => clock.observe({
    activeMs, continuousMs: activeMs, displayOffActiveMs, displayAsleep: displayAsleep ? 1 : 0, displaySleeps: 1,
  }).usableMs, () => "SOAK_TIMEOUT", () => !displayAsleep);
  let settled = false;
  void pending.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(0);
  activeMs = 3_600_000;
  displayOffActiveMs = activeMs;
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  expect(read).toHaveBeenCalledOnce();
  displayAsleep = false;
  activeMs += 25;
  await vi.advanceTimersByTimeAsync(100);
  await expect(pending).resolves.toEqual({ result: "single completed export" });
  expect(read).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not reset an in-flight stall deadline after confirmed display sleep", async () => {
  vi.useFakeTimers();
  let usableMs = 99, asleep = true;
  const read = vi.fn(async () => undefined);
  const pending = waitForSoakResponse(read, async () => {}, 100, "stalled export", () => usableMs, () => "SOAK_TIMEOUT", () => !asleep);
  const rejected = expect(pending).rejects.toMatchObject({ code: "SOAK_TIMEOUT" });
  await vi.advanceTimersByTimeAsync(10);
  expect(read).not.toHaveBeenCalled();
  asleep = false;
  usableMs = 100;
  await vi.advanceTimersByTimeAsync(100);
  await rejected;
});

it("reports genuine awake visibility failure separately from a stalled callback", async () => {
  await expect(waitForSoakResponse(async () => undefined, async () => {}, 100, "occluded host", () => 100, () => "SOAK_VISIBILITY"))
    .rejects.toMatchObject({ code: "SOAK_VISIBILITY" });
  await expect(waitForSoakResponse(async () => undefined, async () => {}, 100, "hung renderer", () => 100))
    .rejects.toMatchObject({ code: "SOAK_TIMEOUT" });
});

it("preserves native failures during display sleep instead of waiting for wake", async () => {
  const read = vi.fn(async () => ({ result: true }));
  await expect(waitForSoakResponse(read, async () => {
    throw Object.assign(Error("Host exited"), { code: "SOAK_HOST_EXIT" });
  }, 100, "asleep host", () => 0, () => "SOAK_TIMEOUT", () => false))
    .rejects.toMatchObject({ code: "SOAK_HOST_EXIT" });
  expect(read).not.toHaveBeenCalled();
});

it("waits within one command before mutation and never repeats it on visibility changes", async () => {
  const document = Object.assign(new EventTarget(), { hidden: true, visibilityState: "hidden" });
  const stage = vi.fn();
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { __captivaSoak: { stage } });
  const mutate = vi.fn();
  const command = (async () => {
    await waitForSoakPageVisibility();
    mutate();
  })();
  await Promise.resolve();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(mutate).not.toHaveBeenCalled();
  document.hidden = false;
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await command;
  document.hidden = true;
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  document.hidden = false;
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(mutate).toHaveBeenCalledOnce();
  expect(stage).toHaveBeenCalledWith("visibility_wait");
});

it("rejects a late true result at the condition deadline instead of extending it by an RPC timeout", () => {
  assertSoakDeadline(100, 99, "label frame");
  expect(() => assertSoakDeadline(100, 100, "label frame")).toThrow("Timed out: label frame");
  expect(() => assertSoakDeadline(100, 131, "pixel readback")).toThrow("Timed out: pixel readback");
});
