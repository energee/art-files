// Serialized into the native page. Keep pixel readback separate from metadata:
// readback can block in the GPU process even while DOM commands still answer.
export function inspectLabelPreview(readPixels = false) {
  const probe = window.__captivaSoak;
  const canvas = [...document.querySelectorAll('canvas[data-preview-plate="art"]')].find(probe.visible);
  const tabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')];
  const state = {
    doc: tabs.length === 1 ? tabs[0].textContent.trim() : null,
    hidden: document.hidden, visibility: document.visibilityState,
    canvas: canvas ? probe.canvasIdentity(canvas) : null,
    frame: Number(canvas?.dataset.previewFrame ?? 0), paintState: canvas?.dataset.previewState ?? null,
    width: canvas?.width ?? 0, height: canvas?.height ?? 0,
    errors: [...document.querySelectorAll('[role="alert"]')].filter(probe.visible).map(e => e.textContent),
  };
  if (!readPixels || !canvas) return state;
  probe.stage('label_sample_copy_started', state);
  const began = performance.now();
  // Preserve the center check plus all sixteen prior grid samples, with one
  // tiny GPU readback rather than seventeen GPU/CPU synchronization points.
  const sample = document.createElement('canvas');
  sample.width = 17; sample.height = 1;
  const context = sample.getContext('2d');
  context.imageSmoothingEnabled = false;
  const points = [[0.5, 0.5]];
  for (let y = 1; y < 5; y++) for (let x = 1; x < 5; x++) points.push([x / 5, y / 5]);
  points.forEach(([x, y], index) => context.drawImage(canvas, Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1, index, 0, 1, 1));
  state.copyMs = performance.now() - began;
  probe.stage('label_readback_started', state);
  const readbackBegan = performance.now();
  state.pixels = Array.from(context.getImageData(0, 0, 17, 1).data);
  state.readbackMs = performance.now() - readbackBegan;
  probe.stage('label_readback_finished', { canvas: state.canvas, frame: state.frame, copyMs: state.copyMs, readbackMs: state.readbackMs });
  return state;
}

export function assertLabelPreview(state, baseline) {
  if (!/^soak-[123]$/.test(state.doc ?? '')) throw new Error('Label preview has no unique active fixture tab');
  if (state.hidden || state.visibility !== 'visible') throw new Error('Label page is not visible');
  if (!state.canvas || state.paintState !== 'painted' || state.frame < 1 || state.width <= 500 || state.height <= 0) throw new Error('Label has no successful current paint');
  if (state.errors.length) throw new Error(`Preview alert: ${state.errors.join('; ')}`);
  if (state.pixels?.length !== 68 || state.pixels[3] === 0) throw new Error('Label preview center is transparent');
  const colors = new Set();
  for (let i = 0; i < state.pixels.length; i += 4) {
    if (state.pixels[i + 3]) colors.add(state.pixels.slice(i, i + 4).join(','));
  }
  if (colors.size < 2) throw new Error('Label preview is blank at every sampled point');
  if (baseline && (state.width !== baseline.width || state.height !== baseline.height
    || state.pixels.some((value, index) => value !== baseline.pixels[index]))) throw new Error('Label preview pixels differ from the active document baseline');
  return state;
}

export function assertDistinctLabelPreview(state, baselines, doc) {
  for (const [otherDoc, baseline] of baselines) {
    if (otherDoc !== doc && state.width === baseline.width && state.height === baseline.height
      && state.pixels.every((value, index) => value === baseline.pixels[index])) {
      throw new Error(`Label preview repeats ${otherDoc}'s artwork in ${doc}`);
    }
  }
}

export function assertFreshLabelFrame(state, before) {
  if (state.doc !== before.doc) throw new Error('Active label changed during background return');
  if (state.canvas === before.canvas && state.frame <= before.frame) throw new Error('Label preview did not repaint after return');
}

/** System suspension and awake display-off time are disjoint native counters.
 * Renderer/process stalls, occlusion and wall-clock changes earn no extra time. */
export function createSoakClock() {
  let previous, initialDisplayOffMs;
  let suspendedMs = 0, suspensions = 0;
  return {
    observe(sample) {
      const { activeMs, continuousMs, displayOffActiveMs = 0, displaySleeps = 0, displayAsleep = 0 } = sample;
      if (![activeMs, continuousMs, displayOffActiveMs, displaySleeps].every(Number.isFinite)
        || displayOffActiveMs < 0 || displaySleeps < 0 || ![0, 1].includes(displayAsleep)) throw new Error('Invalid native soak clock');
      if ((sample.uncertaintyMs ?? 0) > 1) throw new Error('Native clock sample was preempted; suspension cannot be verified');
      let suspensionMs = 0;
      if (previous) {
        const activeDelta = activeMs - previous.activeMs;
        const continuousDelta = continuousMs - previous.continuousMs;
        const displayOffDelta = displayOffActiveMs - previous.displayOffActiveMs;
        if (activeDelta < 0 || continuousDelta < 0 || displayOffDelta < 0 || displaySleeps < previous.displaySleeps) throw new Error('Native soak clock moved backwards');
        if (displayOffDelta > activeDelta + 0.01) throw new Error('Native display-off time exceeds awake elapsed');
        suspensionMs = Math.max(0, continuousDelta - activeDelta);
        if (suspensionMs >= 50) {
          suspendedMs += suspensionMs;
          suspensions++;
        } else suspensionMs = 0;
      }
      initialDisplayOffMs ??= displayOffActiveMs;
      const displayWoke = !!previous && !displayAsleep
        && (previous.displayAsleep === 1 || displaySleeps > previous.displaySleeps);
      previous = { activeMs, continuousMs, displayOffActiveMs, displaySleeps, displayAsleep };
      return {
        suspensionMs, suspendedSeconds: suspendedMs / 1000, suspensions,
        usableMs: activeMs - displayOffActiveMs,
        displayOffSeconds: (displayOffActiveMs - initialDisplayOffMs) / 1000,
        displaySleeps, displayAsleep: displayAsleep === 1, displayWoke,
      };
    },
  };
}

/** Serialized into the page before the operation, never around a retry.
 * An awake hidden page still reaches the unchanged visibility deadline. */
export async function waitForSoakPageVisibility() {
  if (!document.hidden && document.visibilityState === 'visible') return;
  window.__captivaSoak?.stage('visibility_wait');
  await new Promise((resolve) => {
    function check() {
      if (document.hidden || document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', check);
      resolve();
    }
    document.addEventListener('visibilitychange', check);
    check();
  });
}

export function assertSoakVisibility(state, label) {
  if (state.hidden || (state.visibility !== undefined && state.visibility !== 'visible') || state.displayAsleep || state.occluded || state.visible === false) {
    throw Object.assign(new Error(`Visibility unavailable: ${label}; ${JSON.stringify(state)}`), { code: 'SOAK_VISIBILITY' });
  }
}

/** File polling remains independent of WebKit's possibly suspended callback.
 * Refresh native sleep evidence before testing the unchanged awake deadline.
 * Keep late result files intact as evidence rather than accepting late success. */
export async function waitForSoakResponse(readResult, checkFault, until, label, now = Date.now, timeoutCode = () => 'SOAK_TIMEOUT', available = () => true) {
  while (true) {
    await checkFault();
    assertSoakDeadline(until, await now(), label, timeoutCode());
    // Do not consume a response produced just as the display went to sleep.
    // Refresh again after the file read to close the other side of that race.
    const response = available() ? await readResult() : undefined;
    const checkedAt = await now();
    assertSoakDeadline(until, checkedAt, label, timeoutCode());
    if (available() && response !== undefined) return response;
    const pollMs = available() ? Math.max(0, Math.min(100, until - checkedAt)) : 100;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** An absolute deadline is shared by the condition and every RPC inside it. */
export function assertSoakDeadline(until, now, label, code = 'SOAK_TIMEOUT') {
  if (now >= until) throw Object.assign(new Error(`Timed out: ${label}`), { code });
}
