// Summarize a detached native cycle run without attaching to the app or waking it.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const round = n => Math.round(n * 100) / 100;

function distribution(values) {
  if (!values.length) return null;
  const count = values.length;
  const quarter = Math.floor(count / 4);
  const quantile = (sorted, q) => round(sorted[Math.ceil(sorted.length * q) - 1]);
  const ascending = (a, b) => a - b;
  // Compare like-for-like samples chronologically, before sorting the whole series.
  const ends = quarter ? {
    firstQuarterMedian: quantile(values.slice(0, quarter).sort(ascending), 0.5),
    lastQuarterMedian: quantile(values.slice(-quarter).sort(ascending), 0.5),
  } : {};
  values.sort(ascending);
  return { count, median: quantile(values, 0.5), p95: quantile(values, 0.95), max: round(values.at(-1)), ...ends };
}

async function* records(path) {
  const input = createReadStream(path);
  try {
    for await (const line of createInterface({ input })) yield JSON.parse(line);
  } finally {
    input.destroy();
  }
}

// Use the native clock, never the wall clock or a guessed sleep duration. The
// monitor intentionally waits a second between changing views and inspecting
// the canvas. These are observed response times, not a GPU frame benchmark.
async function renderTimings(root, cycles) {
  const selected = { Rendered: [], Can: [], 'Four-Pack': [], Label: [] };
  const labelFrames = [], resumedFrames = [], readbacks = [];
  let selection, labelAt, resumedAt;
  for await (const event of records(join(root, 'host.jsonl'))) {
    if (!event.clock) continue;
    const now = event.clock.activeMs - event.clock.displayOffActiveMs;
    if (event.event === 'command_started') {
      const label = event.label;
      if (label === 'Order isolated window back') resumedAt = now;
      if (label.startsWith('Select View ')) {
        selection = { view: label.slice('Select View '.length), at: now };
        if (selection.view === 'Label') labelAt = now;
      } else if (selection && label === `After selecting View ${selection.view}`) {
        selected[selection.view].push(now - selection.at);
        selection = undefined;
      }
    } else if (event.event === 'animation_frame' && labelAt !== undefined) {
      if (resumedAt === undefined) labelFrames.push(now - labelAt);
      else resumedFrames.push(now - resumedAt);
      labelAt = undefined;
    } else if (event.event === 'label_readback_finished') {
      readbacks.push(event.readbackMs);
      // A live checkpoint may already have another cycle in flight.
      if (resumedAt !== undefined) {
        resumedAt = undefined;
        if (resumedFrames.length === cycles) break;
      }
    }
  }
  return {
    selectionToConfirmation: Object.fromEntries(Object.entries(selected).map(([view, times]) => [view, distribution(times)])),
    labelToCheckedFrame: distribution(labelFrames), returnToCheckedFrame: distribution(resumedFrames),
    pixelReadback: distribution(readbacks),
  };
}

export async function analyzeSoak(root) {
  const run = JSON.parse(await readFile(join(root, 'summary.json'), 'utf8'));
  if (run.scenario !== 'cycle') throw new Error('Overnight qualification needs a cycle report');
  const issues = [...run.failures];
  const expected = run.cycles * 3;
  const completed = run.status === 'completed';
  let verified = 0;
  const seconds = [[], [], []];
  for (const [i, pdf] of run.exports.entries()) {
    const doc = i % 3 + 1;
    if (pdf.doc !== doc || pdf.cycle !== Math.floor(i / 3) + 1 || pdf.verification !== 'passed' ||
        !pdf.sha256 || pdf.sha256 !== run.outputBaselines[doc]?.sha256 || !Number.isFinite(pdf.seconds) || pdf.seconds < 0) {
      issues.push(`Unverified, out-of-order or changed PDF: ${pdf.file}`);
      continue;
    }
    verified++;
    seconds[doc - 1].push(pdf.seconds);
  }
  if (run.hangs) issues.push(`${run.hangs} hang(s)`);
  if (run.timing.complete === false) issues.push('Incomplete usable-time evidence');
  if (run.exports.length !== expected || run.switches !== expected) issues.push('Expected three document switches and exports per cycle');
  if (completed && (!run.cycles || !Number.isFinite(run.requestedSeconds) || run.requestedSeconds < 28800 ||
      !Number.isFinite(run.activeElapsedSeconds) || run.activeElapsedSeconds < run.requestedSeconds)) {
    issues.push('Did not complete the requested eight or more hours of usable time');
  }
  const renderMs = await renderTimings(root, run.cycles);
  if (completed) {
    const views = renderMs.selectionToConfirmation;
    const complete = (timings, count) => timings?.count === count && Number.isFinite(timings.max);
    if (!complete(renderMs.labelToCheckedFrame, expected) || !complete(renderMs.returnToCheckedFrame, run.cycles) ||
        !complete(renderMs.pixelReadback, expected + 2 * run.cycles) ||
        !complete(views.Can, expected) || !complete(views['Four-Pack'], expected) ||
        !complete(views.Label, expected + run.cycles) || !complete(views.Rendered, expected + run.cycles)) {
      issues.push('Incomplete view, label readback or background return evidence');
    }
  }
  const recovered = [];
  const unresolved = new Set(), unresolvedProcesses = new Map();
  const attribution = { samples: 0, affectedSamples: 0, missingAppRoles: 0, missingCoverageSamples: 0, firstGap: null, lastGap: null,
    candidateProcessSamples: 0, attributedProcessSamples: 0, excludedProcessSamples: 0, unavailableProcessSamples: 0,
    unverifiableProcessSamples: 0, birthFallbackProcessSamples: 0, peakUnavailableRssMiB: 0, unmeasuredUnavailableProcessSamples: 0,
    priorIdentitySamples: 0, degradedLookupSamples: 0, methodProcessSamples: {} };
  const roles = ['host', 'webcontent', 'gpu', 'networking'];
  for await (const sample of records(join(root, 'telemetry.jsonl'))) {
    if (sample.elapsedSeconds > run.activeElapsedSeconds) break;
    attribution.samples++;
    const processes = sample.processes ?? [], excluded = sample.excludedWebKit ?? [], unavailable = sample.unavailableAttribution ?? [];
    let unverifiable = 0;
    for (const group of [processes, excluded]) {
      for (const process of group) {
        if (!process.attribution?.identity || !process.attribution?.method) unverifiable++;
        if (process.attribution?.birthSource === 'sysctl-kern-proc-pid') attribution.birthFallbackProcessSamples++;
      }
    }
    if (!Array.isArray(sample.processes) || !Array.isArray(sample.excludedWebKit) ||
        !Array.isArray(sample.unavailableAttribution) || !processes.some(process => process.role === 'host') || unverifiable) {
      attribution.missingCoverageSamples++;
    }
    attribution.attributedProcessSamples += processes.length;
    attribution.excludedProcessSamples += excluded.length;
    attribution.unavailableProcessSamples += unavailable.length;
    attribution.candidateProcessSamples += processes.length + excluded.length + unavailable.length;
    attribution.unverifiableProcessSamples += unverifiable;
    let unavailableRssMiB = 0;
    for (const process of unavailable) {
      if (Number.isFinite(process.rssMiB)) unavailableRssMiB += process.rssMiB;
      else attribution.unmeasuredUnavailableProcessSamples++;
    }
    attribution.peakUnavailableRssMiB = Math.max(attribution.peakUnavailableRssMiB, unavailableRssMiB);
    if (!roles.every(role => processes.some(process => process.role === role))) attribution.missingAppRoles++;
    for (const [method, count] of Object.entries(sample.attributionMethods ?? {})) {
      attribution.methodProcessSamples[method] = (attribution.methodProcessSamples[method] ?? 0) + count;
    }
    if (sample.attributionMethods?.['prior-process-identity']) attribution.priorIdentitySamples++;
    if (sample.nativeAttributionFailure || sample.unavailableAttribution?.length || sample.processes?.some(process => process.attribution?.errors?.length) ||
        sample.excludedWebKit?.some(process => process.attribution?.errors?.length)) {
      attribution.degradedLookupSamples++;
    }
    if (sample.unavailableAttribution?.length) {
      attribution.affectedSamples++;
      attribution.firstGap ??= sample.time;
      attribution.lastGap = sample.time;
      for (const helper of sample.unavailableAttribution) {
        unresolved.add(helper.pid);
        const identity = helper.identity ?? helper.launchedAt ?? 'unknown';
        unresolvedProcesses.set(`${helper.pid}:${identity}`, { pid: helper.pid, identity, executable: helper.executable });
      }
    }
    if (sample.phase === 'after-background' && Number.isFinite(sample.observedRssMiB)) recovered.push(sample.observedRssMiB);
  }
  if (!run.memory.attributionComplete || unresolved.size) {
    issues.push('Incomplete WebKit attribution: RSS covers confirmed app processes only');
  }
  if (!attribution.samples || attribution.missingCoverageSamples ||
      (run.samples !== undefined && run.samples !== attribution.samples)) {
    issues.push('Missing or unverifiable process attribution coverage');
  }
  attribution.resolvedCandidatePercent = attribution.candidateProcessSamples
    ? 100 * (attribution.attributedProcessSamples + attribution.excludedProcessSamples - attribution.unverifiableProcessSamples) / attribution.candidateProcessSamples
    : null;
  // Old telemetry did not record unresolved candidates' RSS. Do not present
  // its measured lower bound as a complete amount of missing process memory.
  if (attribution.unmeasuredUnavailableProcessSamples) attribution.peakUnavailableRssMiB = null;
  if (completed && (recovered.length < run.cycles || !Number.isFinite(run.peakObservedRssMiB) ||
      !Number.isFinite(run.memory.postFixtures.slopeMiBPerHour) ||
      !roles.every(role => Number.isFinite(run.memory.byRole[role]?.slopeMiBPerHour)))) {
    issues.push('Incomplete process memory or post-return samples');
  }
  const slope = trend => trend.slopeMiBPerHour == null ? null : round(trend.slopeMiBPerHour);
  return {
    startedAt: run.startedAt, finishedAt: run.finishedAt, status: run.status,
    qualified: completed && !issues.length, issues,
    usableSeconds: run.activeElapsedSeconds, requestedSeconds: run.requestedSeconds,
    displayOffSeconds: run.timing.displayOffSeconds, suspendedSeconds: run.timing.suspendedSeconds,
    cycles: run.cycles, hangs: run.hangs, verified, exportSecondsByDocument: seconds.map(distribution),
    rssMiB: { peak: round(run.peakObservedRssMiB), afterReturn: distribution(recovered),
      attribution: { ...attribution, unresolvedPids: [...unresolved], unresolvedProcesses: [...unresolvedProcesses.values()] },
      postFixtureSlopePerHour: slope(run.memory.postFixtures),
      roleSlopesPerHour: Object.fromEntries(Object.entries(run.memory.byRole).map(([role, data]) => [role, slope(data)])) },
    renderMs,
    interpretation: 'Label timings include the one-second inspection dwell. Return includes switching through Rendered. These measure observed readiness, not GPU time. RSS is attributed process memory, not heap; trends alone do not establish a leak.',
  };
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/soak-report.mjs REPORT_DIRECTORY');
  const report = await analyzeSoak(process.argv[2]);
  console.log(JSON.stringify(report, null, 2));
  if (!report.qualified) process.exitCode = report.status === 'running' && !report.issues.length ? 2 : 1;
}
