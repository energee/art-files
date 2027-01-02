#!/usr/bin/env node
// macOS only. No user profile, native app bundle, or user document is touched.
// Usage: node scripts/soak.mjs run --seconds 120 --interval 10
//        node scripts/soak.mjs run --scenario background-return --seconds 90 --background-seconds 35
//        node scripts/soak.mjs start --hours 8
//        node scripts/soak.mjs stop /tmp/captiva-soak-... (only this launchd job)
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, statfs, symlink, writeFile } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { PNG } from 'pngjs';
import { assertActiveSoakTab, soakFixtureExpectation, verifySoakPdf } from './soak-verify.mjs';
import { assertDistinctLabelPreview, assertFreshLabelFrame, assertLabelPreview, assertSoakDeadline, assertSoakVisibility, createSoakClock, inspectLabelPreview, waitForSoakPageVisibility, waitForSoakResponse } from './soak-preview.mjs';
import { createSoakAttributor, parseSoakProcesses, verifySoakProcessSnapshot } from './soak-attribution.mjs';

// Fixed locale and timezone make ps birth times comparable with kernel seconds.
const telemetryEnvironment = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
async function monitorCommand(executable, argv, now) {
  const until = await now() + 2000;
  let outcome;
  const child = execFile(executable, argv, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: telemetryEnvironment }, (error, stdout) => {
    outcome = { error, stdout };
  });
  try {
    const result = await waitForSoakResponse(async () => outcome, async () => {}, until, `Telemetry ${executable}`, now);
    if (result.error) throw result.error;
    return result.stdout;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const mode = args[0] ?? 'run';
function option(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index < 0 ? fallback : args[index + 1];
}
function bounded(name, value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return number;
}
const seconds = bounded('duration', option('seconds', Number(option('hours', 8)) * 3600), 10, 86400);
const interval = bounded('interval', option('interval', 90), 1, 600);
const maxRssMiB = bounded('max-rss-mib', option('max-rss-mib', 6144), 512, 32768);
const maxDiskMiB = bounded('max-disk-mib', option('max-disk-mib', 4096), 512, 32768);
const operationMs = bounded('operation timeout', option('operation-timeout', 90), 5, 300) * 1000;
const scenario = option('scenario', 'cycle');
if (!['cycle', 'background-return', 'diagnostics'].includes(scenario)) throw new Error('scenario must be cycle, background-return, or diagnostics');
const backgroundSeconds = bounded('background seconds', option('background-seconds', 35), 1, 3600);
const returns = bounded('background returns', option('returns', 1), 1, 100);
const diagnosticCase = option('diagnostic-case', 'capture');
if (!['capture', 'page-error', 'unresponsive', 'renderer-blocked', 'host-exit', 'idle'].includes(diagnosticCase)) throw new Error('diagnostic-case must be capture, page-error, unresponsive, renderer-blocked, host-exit, or idle');
const xml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function command(executable, argv, options = {}) {
  return execFileSync(executable, argv, { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, ...options });
}
async function loggedCommand(executable, argv, log, cwd) {
  const child = spawn(executable, argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (data) => { void appendFile(log, data); });
  child.stderr.on('data', (data) => { void appendFile(log, data); });
  await new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? accept() : reject(new Error(`${executable} failed: ${code ?? signal}; see ${log}`)));
  });
}
async function prepare(root) {
  const snapshot = join(root, 'snapshot');
  await mkdir(snapshot);
  for (const name of ['src', 'scripts', 'public', 'masters', 'color-profiles', 'package.json', 'index.html', 'vite.config.ts', 'tsconfig.json']) {
    await cp(join(source, name), join(snapshot, name), { recursive: true });
  }
  await symlink(join(source, 'node_modules'), join(snapshot, 'node_modules'));
  await loggedCommand(process.execPath, [join(snapshot, 'node_modules/vite/bin/vite.js'), 'build', '--configLoader', 'runner', '--outDir', join(root, 'build')], join(root, 'build.log'), snapshot);
  await compileHost(root, join(snapshot, 'scripts/soak-host.swift'));
  await mkdir(join(root, 'fixtures'));
  await mkdir(join(root, 'exports'));
  const entries = unzipSync(await readFile(join(snapshot, 'masters/lolev.master')));
  const master = JSON.parse(strFromU8(entries['master.json']));
  master.id = 'captiva-soak-isolated';
  master.name = 'Soak isolated';
  // Keep the bundled master assets intact; full-resolution art lives in each label.
  for (const layer of master.layers) {
    if (layer.id === 'name') layer.lines = [{ text: 'Soak fixture', fill: '#F3CD80', layer: 'metallic' }];
  }
  entries['master.json'] = strToU8(JSON.stringify(master));
  await writeFile(join(root, 'fixtures/soak.master'), zipSync(entries));
  // Independent 4096² art and masks per document: ~128 MiB decoded source pixels/tab.
  // Deterministic patterns compress well on disk, but still allocate full-size GPU/CPU surfaces.
  for (let doc = 0; doc < 3; doc++) {
    const texture = new PNG({ width: 4096, height: 4096 });
    const mask = new PNG({ width: 4096, height: 4096 });
    for (let y = 0; y < 4096; y++) for (let x = 0; x < 4096; x++) {
      const offset = (y * 4096 + x) * 4;
      texture.data[offset] = (x + doc * 67) & 255;
      texture.data[offset + 1] = (y + doc * 31) & 255;
      texture.data[offset + 2] = ((x >>> 4) ^ (y >>> 4) ^ doc * 53) & 255;
      texture.data[offset + 3] = 255;
      const tint = ((x >>> 7) + (y >>> 7) + doc) % 2 ? 255 : 0;
      mask.data.fill(tint, offset, offset + 3); mask.data[offset + 3] = 255;
    }
    const label = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: { name: `Soak ${doc + 1}`, abv: '5.5', styleLine: 'Stability audit' } };
    const archive = { 'label.json': strToU8(JSON.stringify(label)), 'texture/art.png': PNG.sync.write(texture), 'mask/mask.png': PNG.sync.write(mask) };
    await writeFile(join(root, `fixtures/soak-${doc + 1}.label`), zipSync(archive, { level: 0 }));
  }
  const buildFiles = await readdir(join(root, 'build/assets'));
  await writeFile(join(root, 'provenance.json'), JSON.stringify({ source, preparedAt: new Date().toISOString(), node: process.version, os: command('/usr/bin/sw_vers', []), buildFiles, durationSeconds: seconds, intervalSeconds: interval, maxRssMiB, maxDiskMiB, fixture: '3 × independent 4096×4096 RGBA art + mask, embedded bundled logo; native nonpersistent WKWebView; production Vite build snapshot' }, null, 2));
}
async function compileHost(root, script) {
  const contents = join(root, 'Soak Host.app/Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  const identifier = `ee.captiva.soak.${createHash('sha256').update(root).digest('hex').slice(0, 16)}`;
  await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleExecutable</key><string>soak-host</string><key>CFBundleName</key><string>Captiva isolated soak</string><key>LSUIElement</key><true/><key>NSAppSleepDisabled</key><true/></dict></plist>`);
  await loggedCommand('/usr/bin/xcrun', ['swiftc', script, '-o', join(contents, 'MacOS/soak-host')], join(root, 'compile.log'), root);
  return identifier;
}
async function resourceCoalition(pid, now) {
  const output = await monitorCommand('/bin/launchctl', ['print', `pid/${pid}`], now);
  const block = output.match(/resource coalition = \{([\s\S]*?)\n\t\}/)?.[1];
  const id = block?.match(/\bID = (\d+)/)?.[1];
  if (!id) throw new Error(`No resource coalition for PID ${pid}`);
  return { id, name: block.match(/\bname = (.+)/)?.[1], bundleId: block.match(/bundle ID = (.+)/)?.[1] };
}
function recordTrend(trend, elapsedSeconds, rssMiB) {
  const x = elapsedSeconds / 3600;
  trend.samples++;
  trend.firstMiB ??= rssMiB;
  trend.firstElapsedSeconds ??= elapsedSeconds;
  trend.spanSeconds = elapsedSeconds - trend.firstElapsedSeconds;
  trend.lastMiB = rssMiB;
  trend.peakMiB = Math.max(trend.peakMiB ?? 0, rssMiB);
  trend.deltaMiB = rssMiB - trend.firstMiB;
  trend.sumX += x; trend.sumY += rssMiB; trend.sumXX += x * x; trend.sumXY += x * rssMiB;
  const divisor = trend.samples * trend.sumXX - trend.sumX ** 2;
  trend.slopeMiBPerHour = divisor > 0 ? (trend.samples * trend.sumXY - trend.sumX * trend.sumY) / divisor : null;
}
function newTrend() { return { samples: 0, sumX: 0, sumY: 0, sumXX: 0, sumXY: 0 }; }
async function treeBytes(path) {
  let bytes = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const file = join(path, entry.name);
    try { bytes += entry.isDirectory() ? await treeBytes(file) : (await stat(file)).size; }
    catch (error) { if (error.code !== 'ENOENT') throw error; } // RPC responses may be consumed during a sample.
  }
  return bytes;
}

async function run(root) {
  const wallStarted = new Date().getTime();
  let started = 0, awakeStarted = 0, deadline = Infinity, nativeActiveMs = 0, nativeUsableMs = 0, displayAsleep = false;
  const summary = { startedAt: new Date(wallStarted).toISOString(), requestedSeconds: seconds, scenario, backgroundSeconds, cycles: 0, switches: 0, exports: [], outputBaselines: {}, failures: [], hangs: 0, peakObservedRssMiB: 0, samples: 0,
    timing: { metric: 'Usable runtime is native awake elapsed minus independently sampled confirmed display-off awake time (nominal 20ms sampling, conservative transition edges). System suspension is continuous minus awake elapsed, disjoint from display-off time. Occlusion and process stalls remain timed.', suspendedSeconds: 0, suspensions: 0, displayOffSeconds: 0, displaySleeps: 0 },
    memory: { metric: 'Sum of ps resident set MiB for the isolated LaunchServices resource coalition only, bracketed by stable native process identities and matched by native libproc coalition IDs, prior confirmed native identities, or identity-verified launchctl. Candidate coverage includes unrelated WebKit processes and unknowns, not just recognized app roles. Every fallback and unresolved candidate is recorded; shared pages may be counted more than once. Not JS heap or physical footprint.', all: newTrend(), postFixtures: newTrend(), byPhase: {}, byRole: {} },
    gpuTelemetry: 'System-wide IOAccelerator PerformanceStatistics only, not attributable per-app VRAM; never used for the per-app RSS limit.',
    limitations: 'Native WKWebView in a one-point borderless host below application windows. Other windows can occlude it; unavailable visibility fails verification while the display is awake. Not packaged Tauri/native Save dialogs. Does not wake the display, assert power settings, induce physical sleep or GPU restarts. Measured system suspension and awake display-off time are reported separately and excluded from deadlines and usable run time. RSS excludes swapped/compressed pages; system pressure is reported separately. Short-run slopes are observations, not leak or overnight-stability verdicts.' };
  let host, hostPid, coalition, server, sampling, samplingTask, monitor, monitorTask, diagnosticTask, nativeReadTask;
  let clockProcess, clockLines, clockPending, clockTask, clockFault, intendedVisible = true;
  const clock = createSoakClock();
  async function refreshClock() {
    clockTask ??= (async () => {
      if (clockFault) throw clockFault;
      let accept, decline;
      const promise = new Promise((resolve, reject) => { accept = resolve; decline = reject; });
      clockPending = { resolve: accept, reject: decline };
      let timeoutImmediate;
      // On wake a due timer can run before the already-readable pipe. Drain
      // that I/O turn before deciding the independent clock actually failed.
      const timer = setTimeout(() => {
        timeoutImmediate = setImmediate(() => decline(Object.assign(new Error('Independent native clock did not answer within 2 seconds'), { code: 'SOAK_CLOCK' })));
      }, 2000);
      try {
        clockProcess.stdin.write('\n');
        const sample = await promise;
        const timing = clock.observe(sample);
        nativeActiveMs = sample.activeMs;
        nativeUsableMs = timing.usableMs;
        const displayChanged = displayAsleep !== timing.displayAsleep;
        displayAsleep = timing.displayAsleep;
        Object.assign(summary.timing, { suspendedSeconds: timing.suspendedSeconds, suspensions: timing.suspensions, displayOffSeconds: timing.displayOffSeconds, displaySleeps: timing.displaySleeps, displayAsleep });
        if (timing.suspensionMs) await event({ event: 'system_suspension', ...timing, phase });
        if (displayChanged || timing.displayWoke) await event({ event: displayAsleep ? 'display_sleep_paused' : 'display_wake_resumed', ...timing, phase });
        if (!displayAsleep && intendedVisible && (timing.suspensionMs || timing.displayWoke)) {
          await writeFile(join(root, 'visibility.requested'), 'resume');
        }
      } catch (error) {
        summary.timing.complete = false;
        clockFault ??= Object.assign(error, { code: 'SOAK_CLOCK' });
        throw clockFault;
      } finally { clearTimeout(timer); clearImmediate(timeoutImmediate); clockPending = undefined; }
    })().finally(() => { clockTask = undefined; });
    return clockTask;
  }
  const activeNow = async () => {
    await refreshClock();
    return nativeUsableMs;
  };
  let samplingBusy = false, sequence = 0, stopped = false, interruption, phase = 'startup', fixturesReady = false;
  const stopController = new AbortController();
  async function pause(milliseconds) {
    const until = await activeNow() + milliseconds;
    while (!stopped) {
      const remaining = until - await activeNow();
      if (remaining <= 0) return;
      await delay(Math.min(1000, remaining), undefined, { signal: stopController.signal });
    }
  }
  let nativeOffset = 0, nativeRemainder = '', nativeFault, lastGoodScreenshot;
  const nativeCounts = {}, nativeFailures = [], completedDownloads = new Set(), outputFixtures = new Map(), previewBaselines = new Map();
  const attributeProcesses = createSoakAttributor();
  const executablePaths = new Map();
  let lastNativeCommand, lastNativeVisibility;
  const commandEvidenceEvents = { command_started: true, javascript_entered: true, javascript_finished: true, visibility_wait: true, label_sample_copy_started: true, label_readback_started: true, label_readback_finished: true, animation_frame: true };
  const visibilityEvidenceEvents = { page_visibility: true, window_occlusion: true, window_shown: true, window_hidden: true, window_restored_after_suspension: true };
  const nativeBuffer = Buffer.allocUnsafe(65536), nativeDecoder = new StringDecoder('utf8');
  const fatalEvents = new Set(['web_content_terminated', 'navigation_failed', 'download_failed', 'page_error', 'unhandled_rejection', 'command_failed', 'response_failed', 'external_navigation_blocked']);
  const event = async (record) => appendFile(join(root, 'events.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n');
  function consumeNativeEvents() {
    nativeReadTask ??= readNativeEvents().finally(() => { nativeReadTask = undefined; });
    return nativeReadTask;
  }
  function diagnosticsOnce() {
    diagnosticTask ??= collectDiagnostics();
    return diagnosticTask;
  }
  function stopWithFailure(error) {
    summary.failureReason ??= error.code ?? 'SOAK_MONITOR_FAILURE';
    if (!summary.failures.some((failure) => failure.includes(error.message))) summary.failures.push(error.stack ?? String(error));
    stopped = true;
    stopController.abort();
  }
  function interrupt(signal) {
    interruption = signal;
    stopped = true;
    stopController.abort();
  }
  const onTerm = () => interrupt('SIGTERM');
  const onInt = () => interrupt('SIGINT');
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInt);
  async function readNativeEvents() {
    if (clockProcess) await refreshClock();
    let handle;
    try {
      handle = await open(join(root, 'host.jsonl'), 'r');
      let bytesRead;
      do {
        ({ bytesRead } = await handle.read(nativeBuffer, 0, nativeBuffer.length, nativeOffset));
        nativeOffset += bytesRead;
        const lines = (nativeRemainder + nativeDecoder.write(nativeBuffer.subarray(0, bytesRead))).split('\n');
        nativeRemainder = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const record = JSON.parse(line);
          nativeCounts[record.event] = (nativeCounts[record.event] ?? 0) + 1;
          if (commandEvidenceEvents[record.event]) lastNativeCommand = record;
          if (visibilityEvidenceEvents[record.event]) lastNativeVisibility = record;
          if (record.event === 'download_finished') completedDownloads.add(record.path);
          if (fatalEvents.has(record.event)) {
            const message = `Native ${record.event}: ${record.error ?? ''}`;
            if (nativeFailures.length < 100) nativeFailures.push(message);
            nativeFault ??= Object.assign(new Error(message), { code: 'SOAK_NATIVE_FAILURE' });
          }
        }
      } while (bytesRead === nativeBuffer.length);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    finally { await handle?.close(); }
  }
  async function collectDiagnostics(id = 'failure') {
    const until = Date.now() + 5500; // Independent, bounded failure capture, not a run/operation deadline.
    await event({ event: 'diagnostics_requested', id, phase, hostPid, commandSequence: sequence });
    await writeFile(join(root, `${id}-runner.json`), JSON.stringify({
      phase, hostPid, commandSequence: sequence, lastGoodScreenshot,
      hostExitCode: host?.exitCode, hostSignal: host?.signalCode,
      nativeFault: nativeFault?.message, memory: summary.memory, lastNativeCommand, lastNativeVisibility,
      timing: summary.timing, failureReason: summary.failureReason,
      systemPressure: summary.systemPressure,
    }, null, 2));
    await writeFile(join(root, 'diagnostic.pending'), JSON.stringify({ id }));
    await rename(join(root, 'diagnostic.pending'), join(root, 'diagnostic.json'));
    while (Date.now() < until) {
      try {
        const result = JSON.parse(await readFile(join(root, `${id}-diagnostic.json`), 'utf8'));
        await event({ event: 'diagnostics_finished', id, ...result });
        summary.diagnostics = { id, ...result, lastGoodScreenshot };
        return result;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (host?.exitCode !== null || host?.signalCode !== null) break;
      await delay(100);
    }
    const result = { unavailable: 'Host exited or did not answer independent diagnostic channel within 5.5 seconds', hostPid, phase, commandSequence: sequence };
    await writeFile(join(root, `${id}-diagnostic.json`), JSON.stringify(result, null, 2));
    summary.diagnostics = { id, ...result, lastGoodScreenshot };
    return result;
  }
  async function readProcessRows() {
    return parseSoakProcesses(await monitorCommand('/bin/ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,lstart=,comm='], activeNow), hostPid);
  }
  async function nativeProcesses(pids) {
    return JSON.parse(await monitorCommand(join(root, 'Soak Host.app/Contents/MacOS/soak-host'), ['--attribution', ...pids.map(String)], activeNow));
  }
  async function appProcesses() {
    // The first ps discovers candidates; only the second, natively bracketed
    // snapshot supplies RSS. New/replaced candidates stay unresolved this time.
    const candidates = await readProcessRows();
    let before = [], nativeFailure;
    try { before = await nativeProcesses(candidates.map(row => row.pid)); }
    catch (error) { nativeFailure = error.message; }
    const rows = await readProcessRows();
    for (const row of rows) {
      // macOS ps reports /System/Library aliases while proc_pidpath can report
      // the backing Cryptex volume. Resolve actual aliases, never strip prefixes.
      let canonical = executablePaths.get(row.executable);
      if (!canonical) {
        try { canonical = await realpath(row.executable); executablePaths.set(row.executable, canonical); }
        catch (error) {
          if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
          row.executableResolutionError = `Executable realpath unavailable: ${error.message}`;
        }
      }
      row.canonicalExecutable = canonical;
    }
    let native = [];
    try { native = verifySoakProcessSnapshot(before, await nativeProcesses(rows.map(row => row.pid))); }
    catch (error) { nativeFailure = [nativeFailure, error.message].filter(Boolean).join('; '); }
    const result = await attributeProcesses(rows, native, coalition, pid => resourceCoalition(pid, activeNow), nativeFailure,
      async pid => (await nativeProcesses([pid]))[0]);
    if (!result.attributed.some(record => record.pid === hostPid)) {
      const host = rows.find(row => row.pid === hostPid);
      const observation = native.find(record => record.pid === hostPid);
      throw new Error(`Isolated host missing from attributed memory sample: ${JSON.stringify({ hostPid, host, observation, nativeFailure })}`);
    }
    return result;
  }
  async function sample() {
    if (samplingBusy) return;
    samplingBusy = true;
    const measurementPhase = phase;
    const sampleStarted = await activeNow();
    try {
      const { attributed: processes, excluded, unavailable, methods, nativeFailure, coverage } = await appProcesses();
      const rssMiB = processes.reduce((sum, process) => sum + process.rssMiB, 0);
      const roles = {};
      for (const process of processes) roles[process.role] = (roles[process.role] ?? 0) + process.rssMiB;
      const elapsedSeconds = (await activeNow() - started) / 1000;
      recordTrend(summary.memory.all, elapsedSeconds, rssMiB);
      if (fixturesReady) recordTrend(summary.memory.postFixtures, elapsedSeconds, rssMiB);
      recordTrend(summary.memory.byPhase[measurementPhase] ??= newTrend(), elapsedSeconds, rssMiB);
      for (const role of ['host', 'webcontent', 'gpu', 'networking']) {
        recordTrend(summary.memory.byRole[role] ??= newTrend(), elapsedSeconds, roles[role] ?? 0);
      }
      summary.memory.excludedWebKitProcesses = excluded.length;
      summary.memory.unavailableAttribution = unavailable;
      summary.memory.attributionCoverage = coverage;
      summary.memory.attributionComplete = (summary.memory.attributionComplete ?? true) && coverage.complete;
      summary.memory.attributionMethods ??= {};
      for (const [method, count] of Object.entries(methods)) summary.memory.attributionMethods[method] = (summary.memory.attributionMethods[method] ?? 0) + count;
      if (nativeFailure) summary.memory.nativeAttributionFailureSamples = (summary.memory.nativeAttributionFailureSamples ?? 0) + 1;
      const [gpuRaw, memory, swap, pressureRaw] = await Promise.all([
        monitorCommand('/usr/sbin/ioreg', ['-r', '-c', 'IOAccelerator', '-l', '-w', '0'], activeNow),
        monitorCommand('/usr/bin/vm_stat', [], activeNow),
        monitorCommand('/usr/sbin/sysctl', ['vm.swapusage'], activeNow),
        monitorCommand('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], activeNow),
      ]);
      const pressure = Number(pressureRaw.trim());
      summary.systemPressure ??= { metric: 'kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical; system-wide, not app-attributed', warningSamples: 0, criticalSamples: 0 };
      summary.systemPressure.last = pressure;
      if (pressure === 2) summary.systemPressure.warningSamples++;
      if (pressure === 4) summary.systemPressure.criticalSamples++;
      summary.systemPressure.lastSwap = swap.trim();
      const gpu = gpuRaw.split('\n').filter((line) => /PerformanceStatistics|model|CFBundleIdentifier/.test(line));
      const gpuStats = Object.fromEntries([...gpu.join('\n').matchAll(/"([^"]+)"=(-?\d+)/g)].map((match) => [match[1], Number(match[2])]));
      summary.baselineObservedRssMiB ??= rssMiB;
      summary.lastObservedRssMiB = rssMiB;
      summary.gpuFirst ??= gpuStats;
      summary.gpuLast = gpuStats;
      summary.peakGpuInUseMiB = Math.max(summary.peakGpuInUseMiB ?? 0, (gpuStats['In use system memory'] ?? 0) / 1048576);
      const free = await statfs(root);
      const diskMiB = await treeBytes(root) / 1048576;
      await appendFile(join(root, 'telemetry.jsonl'), JSON.stringify({ time: new Date().toISOString(), elapsedSeconds, sampleMs: await activeNow() - sampleStarted, phase: measurementPhase, processes, excludedWebKit: excluded, unavailableAttribution: unavailable, attributionCoverage: coverage, attributionMethods: methods, nativeAttributionFailure: nativeFailure, coalition, observedRssMiB: rssMiB, gpu, gpuAvailable: gpu.length > 0, memory, swap, pressure, lastNativeCommand, lastNativeVisibility, diskMiB, freeDiskMiB: Number(free.bavail) * Number(free.bsize) / 1048576 }) + '\n');
      summary.samples++;
      summary.peakObservedRssMiB = Math.max(summary.peakObservedRssMiB, rssMiB);
      if (rssMiB > maxRssMiB || diskMiB > maxDiskMiB || Number(free.bavail) * Number(free.bsize) < 2 * 1024 ** 3) throw new Error(`Safety limit: RSS ${rssMiB.toFixed(0)} MiB, disk ${diskMiB.toFixed(0)} MiB; minimum free disk 2 GiB`);
    } finally { samplingBusy = false; }
  }
  async function rpc(script, extra = {}, conditionDeadline = deadline) {
    if (!extra.action && intendedVisible && extra.visibility !== 'probe') {
      // Wait inside this one invocation, before any mutation. No shortcut,
      // export or picker command is replayed after either kind of sleep.
      script = `await (${waitForSoakPageVisibility.toString()})(); ${script}`;
    }
    await consumeNativeEvents();
    const began = await activeNow();
    const displaySleepsAtStart = summary.timing.displaySleeps;
    const until = Math.min(deadline, conditionDeadline, began + operationMs);
    const label = extra.label ?? extra.action ?? phase;
    assertSoakDeadline(until, began, label);
    if (nativeFault) throw nativeFault;
    if (stopped) throw new Error('Host stopped before native operation');
    const id = String(++sequence);
    await event({ event: 'command', id, phase, label: extra.label ?? '', action: extra.action ?? 'javascript', fixture: extra.fixture, script: script.slice(0, 1500) });
    const path = join(root, `result-${id}.json`);
    await writeFile(join(root, 'command.pending'), JSON.stringify({ id, script, ...extra }));
    await rename(join(root, 'command.pending'), join(root, 'command.json'));
    const text = await waitForSoakResponse(async () => {
      try { return await readFile(path, 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }, async () => {
      await consumeNativeEvents();
      if (nativeFault) throw nativeFault;
      if (stopped) throw new Error(`Host stopped during operation ${id}`);
    }, until, `${id}, ${label}`, activeNow, () => {
      if (intendedVisible && (lastNativeCommand?.event === 'visibility_wait'
        || lastNativeVisibility?.hidden || lastNativeVisibility?.occluded)) return 'SOAK_VISIBILITY';
      return 'SOAK_TIMEOUT';
    }, () => !displayAsleep);
    const { result } = JSON.parse(text);
    await rm(path);
    if (result?.error) throw Object.assign(new Error(`${result.error}${result.details ? `: ${JSON.stringify(result.details)}` : ''}`), { code: result.code ?? 'SOAK_COMMAND_FAILURE' });
    // A native visibility snapshot can precede the sleep that delayed its
    // receipt. Refresh only that read-only observation, never replay show or
    // any application command, and keep the original operation deadline.
    if (['show', 'visibility'].includes(extra.action)
      && (result?.displayAsleep || displaySleepsAtStart !== summary.timing.displaySleeps)) {
      return rpc('', { action: 'visibility', label: `${label}: fresh state after display wake` }, until);
    }
    if (await activeNow() - began > 1000) await event({ event: 'slow_command', id, phase, label, elapsedMs: await activeNow() - began, lastNativeCommand, lastNativeVisibility });
    return result;
  }
  async function waitFor(expression, label, conditionDeadline = deadline, timeoutCode = 'SOAK_TIMEOUT', visibilityProbe = false) {
    const until = Math.min(deadline, conditionDeadline, await activeNow() + operationMs);
    while (await activeNow() < until) {
      if (await rpc(`return !!(${expression})`, { label: `Wait: ${label}`, visibility: visibilityProbe ? 'probe' : 'required' }, until)) return;
      await delay(Math.min(200, Math.max(0, until - await activeNow())));
    }
    throw Object.assign(new Error(`Timed out: ${label}`), { code: timeoutCode });
  }
  const key = (key, shift = false) => rpc(`document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)},metaKey:true,shiftKey:${shift},bubbles:true})); return true`, { label: `Shortcut ${key}` });
  async function uiState(label) {
    const state = await rpc('return JSON.parse(JSON.stringify(window.__captivaSoak.snapshot()))', { label });
    await event({ event: 'ui_state', label, phase, ...state });
    return state;
  }
  async function activeDocument(doc, label) {
    await waitFor(`(()=>{const tabs=[...document.querySelectorAll('[role="tab"][aria-selected="true"]')];return tabs.length===1&&tabs[0].textContent.trim()===${JSON.stringify(`soak-${doc}`)}&&window.__captivaSoak.visible(tabs[0])})()`, `${label}: active fixture tab soak-${doc}`);
    assertActiveSoakTab((await uiState(label)).tabs, doc);
  }
  async function ensureVisible(label) {
    const until = Math.min(deadline, await activeNow() + operationMs);
    let state = await rpc('return {hidden:document.hidden,visibility:document.visibilityState}', { label: `${label}: visibility`, visibility: 'probe' }, until);
    let native = await rpc('', { action: 'visibility', label: `${label}: native visibility` }, until);
    if (state.hidden || state.visibility !== 'visible' || !native.visible || native.occluded || native.displayAsleep) {
      await rpc('', { action: 'show', label: `${label}: restore quiet host` }, until);
      native = await rpc('', { action: 'visibility', label: `${label}: quiet host restored` }, until);
      assertSoakVisibility(native, label);
      await waitFor(`!document.hidden && document.visibilityState === 'visible'`, `${label}: page visible`, until, 'SOAK_VISIBILITY', true);
      native = await rpc('', { action: 'visibility', label: `${label}: restored native visibility` }, until);
      state = await rpc('return {hidden:document.hidden,visibility:document.visibilityState}', { label: `${label}: verify visibility`, visibility: 'probe' }, until);
    }
    assertSoakVisibility(native, label);
    assertSoakVisibility(state, label);
  }
  async function palette(text, extra = {}) {
    phase = `palette:${text}`;
    await ensureVisible(phase);
    await key('k');
    await waitFor(`window.__captivaSoak.palette()?.querySelector('[cmdk-input]')`, 'active open command palette');
    await rpc(`const probe=window.__captivaSoak; const input=probe.palette()?.querySelector('[cmdk-input]'); if(!probe.visible(input))throw Error('Active palette input missing'); input.focus(); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,${JSON.stringify(text)}); input.dispatchEvent(new Event('input',{bubbles:true})); return true`, { label: `Search ${text}` });
    const value = text === 'Open Master' ? 'File Open Master…' : `View ${text}`;
    const target = `const probe=window.__captivaSoak; const dialog=probe.palette(); const item=dialog&&[...dialog.querySelectorAll('[cmdk-item]')].find(e=>e.getAttribute('data-value')===${JSON.stringify(value)}&&probe.visible(e)&&!e.matches(':disabled,[aria-disabled="true"],[data-disabled]:not([data-disabled="false"])'));`;
    await waitFor(`(()=>{${target}return !!item})()`, `enabled visible ${value}`);
    await uiState(`Before selecting ${value}`);
    await rpc(`${target} if(!item)throw Error('Enabled item disappeared from active palette'); item.click(); return {value:item.getAttribute('data-value'),dialog:probe.describe(dialog)}`, { ...extra, label: `Select ${value}` });
    // Closing animation nodes may still exist, but must no longer be open.
    // Never send Escape/retry to conceal a genuinely stuck open palette.
    await waitFor(`![...document.querySelectorAll('[role="dialog"]')].some(e=>e.querySelector('[cmdk-input]')&&window.__captivaSoak.open(e))`, 'palette actually closed');
    if (['Rendered', 'Can', 'Label', 'Four-Pack', 'One Can'].includes(text)) {
      const view = ['Four-Pack', 'One Can'].includes(text) ? 'Can' : text;
      await waitFor(`[...document.querySelectorAll('[role="group"][aria-label="View mode"] button[aria-pressed="true"]')].some(e=>window.__captivaSoak.visible(e)&&e.textContent.trim()===${JSON.stringify(view)})`, `${view} view selected`);
      if (['Four-Pack', 'One Can'].includes(text)) {
        await waitFor(`[...document.querySelectorAll('[role="group"][aria-label="Cans shown"] button[aria-pressed="true"]')].some(e=>window.__captivaSoak.visible(e)&&e.getAttribute('aria-label')===${JSON.stringify(text === 'Four-Pack' ? 'Four-pack' : 'One can')})`, `${text} selected`);
      }
    }
    await uiState(`After selecting ${value}`);
  }
  async function snapshot(name, label) {
    await rpc('', { action: 'snapshot', screenshot: name, label });
    lastGoodScreenshot = name;
  }
  async function labelPreview(label, before) {
    await ensureVisible(label);
    const until = Math.min(deadline, await activeNow() + operationMs);
    const inspect = `(${inspectLabelPreview.toString()})`;
    await waitFor(`(()=>{const s=${inspect}();return !s.hidden&&s.visibility==='visible'&&s.canvas&&s.paintState==='painted'&&s.frame>0&&s.width>500})()`, `${label}: visible successful label frame`, until);
    await rpc(`await new Promise(resolve=>requestAnimationFrame(()=>{window.__captivaSoak.stage('animation_frame');resolve()})); return {hidden:document.hidden,visibility:document.visibilityState}`, { label: `${label}: animation frame` }, until);
    const state = await rpc(`return ${inspect}(true)`, { label: `${label}: pixel readback` }, until);
    await event({ event: 'label_preview', label, phase, ...state });
    assertLabelPreview(state, previewBaselines.get(state.doc));
    assertDistinctLabelPreview(state, previewBaselines, state.doc);
    if (before) assertFreshLabelFrame(state, before);
    previewBaselines.set(state.doc, state);
    return state;
  }
  async function backgroundReturn(iteration, hiddenSeconds = backgroundSeconds) {
    if (await activeNow() + hiddenSeconds * 1000 + 5000 >= deadline) throw new Error('Duration too short for requested background-return scenario');
    phase = 'before-background';
    await uiState(`Before background ${iteration}`);
    const before = await labelPreview(`Before background ${iteration}`);
    await snapshot('before-background.png', 'Before background screenshot');
    await sample();
    const hiddenAt = await activeNow();
    phase = 'background';
    intendedVisible = false;
    const nativeHidden = await rpc('', { action: 'hide', label: 'Order isolated window out' });
    if (nativeHidden.visible) throw new Error('Native window did not order out before background');
    await waitFor(`document.hidden && document.visibilityState === 'hidden'`, 'page actually hidden before background dwell');
    await pause(hiddenSeconds * 1000);
    await sample();
    phase = 'background-return';
    const returnedAt = await activeNow();
    intendedVisible = true;
    const nativeVisibility = await rpc('', { action: 'show', label: 'Order isolated window back' });
    assertSoakVisibility({ visible: nativeVisibility.visible, displayAsleep: nativeVisibility.displayAsleep }, 'background return');
    const actualHiddenSeconds = (returnedAt - hiddenAt) / 1000;
    // This is deliberately immediate: reproduce the first command after return
    // without a stabilizing sleep that would conceal the palette/resize race.
    await palette('Rendered');
    await palette('Label');
    const preview = await labelPreview(`After background ${iteration}`, before);
    phase = 'after-background';
    await uiState(`After background ${iteration}`);
    await snapshot('after-background.png', 'After background screenshot');
    await sample();
    await event({ event: 'background_return', iteration, nativeVisibility, previewOpaque: true, frame: preview.frame, canvas: preview.canvas, readbackMs: preview.readbackMs, hiddenSeconds: actualHiddenSeconds, recoverySeconds: (await activeNow() - returnedAt) / 1000 });
  }
  async function exported() {
    return (await readdir(join(root, 'exports'))).filter((name) => /\.(pdf|ai|psd)$/i.test(name));
  }
  async function exportPdf(doc) {
    phase = `export:soak-${doc}`;
    await activeDocument(doc, `Before export, cycle ${summary.cycles + 1}`);
    const before = new Set(await exported());
    const begin = await activeNow();
    await key('e');
    const until = Math.min(deadline, await activeNow() + operationMs);
    let preflightAccepted = false;
    while (await activeNow() < until) {
      await consumeNativeEvents();
      if (nativeFault) throw nativeFault;
      const files = (await exported()).filter((name) => !before.has(name));
      for (const file of files) {
        const path = join(root, 'exports', file);
        if (!completedDownloads.has(path)) continue;
        completedDownloads.delete(path);
        const data = await readFile(path);
        assertSoakDeadline(until, await activeNow(), `PDF export/download: soak-${doc}`);
        const record = { file, doc, cycle: summary.cycles + 1, bytes: data.length, seconds: (await activeNow() - begin) / 1000 };
        summary.exports.push(record);
        try {
          Object.assign(record, await verifySoakPdf(data, outputFixtures.get(doc), summary.outputBaselines[doc]));
          assertSoakDeadline(until, await activeNow(), `PDF verification: soak-${doc}`);
          record.verification = 'passed';
        } catch (error) {
          Object.assign(record, error.inspection, { verification: 'failed', error: error.message });
          await event({ event: 'export_verification_failed', ...record });
          // Leave the bad file and previous successful outputs intact for diagnosis.
          throw Object.assign(new Error(`Export ${path}, document ${doc}, cycle ${record.cycle}: ${error.message}`, { cause: error }), { code: error.code });
        }
        summary.outputBaselines[doc] ??= { file, cycle: record.cycle, sha256: record.sha256 };
        await event({ event: 'export', ...record });
        // Retain each document's baseline plus the latest three successful outputs.
        const baselineFiles = new Set(Object.values(summary.outputBaselines).map((baseline) => baseline.file));
        const previous = await exported();
        previous.sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]));
        for (const old of previous.slice(0, -3)) {
          if (!baselineFiles.has(old)) await rm(join(root, 'exports', old));
        }
        return;
      }
      // A download can finish while the one-point host is occluded. Keep
      // processing its native receipt instead of blocking on an optional
      // dialog that might never be shown. Never click a hidden page.
      if (!preflightAccepted) {
        preflightAccepted = await rpc(`
          if (document.hidden || document.visibilityState !== 'visible') return false;
          const probe = window.__captivaSoak;
          const dialog = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')]
            .find(e => probe.open(e) && probe.visible(e) && e.textContent.includes('Print preflight'));
          const button = dialog && [...dialog.querySelectorAll('button')]
            .find(e => probe.visible(e) && !e.disabled && e.textContent.trim() === 'Export anyway');
          if (!button) return false;
          button.click();
          return true;
        `, { label: 'Accept active print preflight', visibility: 'probe' }, until);
        if (preflightAccepted) await event({ event: 'preflight_accepted' });
      }
      await delay(200);
    }
    throw Object.assign(new Error('PDF export/download timeout'), { code: 'SOAK_TIMEOUT' });
  }
  try {
    clockProcess = spawn(join(root, 'Soak Host.app/Contents/MacOS/soak-host'), ['--clock'], { stdio: ['pipe', 'pipe', 'pipe'] });
    clockLines = createInterface({ input: clockProcess.stdout });
    clockLines.on('line', (line) => {
      try { clockPending?.resolve(JSON.parse(line)); }
      catch (error) { clockPending?.reject(error); }
    });
    const failClock = (error) => {
      clockFault ??= Object.assign(error, { code: 'SOAK_CLOCK' });
      clockPending?.reject(clockFault);
      if (!stopped) stopWithFailure(clockFault);
    };
    clockProcess.on('error', failClock);
    clockProcess.stdin.on('error', failClock);
    clockProcess.on('exit', (code, signal) => failClock(new Error(`Independent native clock exited: ${code ?? signal}`)));
    clockProcess.stderr.on('data', (data) => { void appendFile(join(root, 'clock-stderr.log'), data); });
    await refreshClock();
    started = nativeUsableMs;
    awakeStarted = nativeActiveMs;
    deadline = started + seconds * 1000;
    server = createServer(async (request, response) => {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const target = resolve(root, 'build', `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!target.startsWith(join(root, 'build') + '/')) { response.writeHead(403).end(); return; }
      try {
        await stat(target);
        const mime = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml' };
        response.setHeader('Content-Type', mime[extname(target)] ?? 'application/octet-stream');
        createReadStream(target).pipe(response);
      } catch (error) { response.writeHead(error.code === 'ENOENT' ? 404 : 500).end(); }
    });
    await new Promise((accept) => server.listen(0, '127.0.0.1', accept));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await writeFile(join(root, 'host.jsonl'), '');
    await writeFile(join(root, 'host-stderr.log'), '');
    await rm(join(root, 'host-ready.json'), { force: true });
    await rm(join(root, 'stop.requested'), { force: true });
    // LaunchServices gives this disposable app its own resource coalition.
    // Direct spawning inherits the terminal's coalition and cannot attribute XPC RSS.
    host = spawn('/usr/bin/open', ['-n', '-g', '-W', '--stdout', join(root, 'host.jsonl'), '--stderr', join(root, 'host-stderr.log'), join(root, 'Soak Host.app'), '--args', root, origin, String(process.pid)], { stdio: 'ignore' });
    host.once('error', (error) => stopWithFailure(new Error(`Host launch: ${error.message}`)));
    host.once('exit', (code, signal) => { if (!stopped) stopWithFailure(Object.assign(new Error(`Host exited ${code ?? signal}`), { code: 'SOAK_HOST_EXIT' })); });
    const readyUntil = await activeNow() + 10000;
    while (!hostPid && await activeNow() < readyUntil && !stopped) {
      try { hostPid = JSON.parse(await readFile(join(root, 'host-ready.json'), 'utf8')).pid; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!hostPid) await delay(100);
    }
    if (!hostPid) throw new Error('Isolated native app did not start within 10 seconds');
    coalition = await resourceCoalition(hostPid, activeNow);
    if (!coalition.bundleId?.startsWith('ee.captiva.soak.')) throw new Error(`Host lacks isolated app coalition: ${JSON.stringify(coalition)}`);
    summary.memory.attribution = { hostPid, ...coalition };
    await writeFile(join(root, 'run-provenance.json'), JSON.stringify({
      launchedAt: new Date().toISOString(), source, build: await realpath(join(root, 'build')),
      runnerSha256: createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex'),
      verifierSha256: createHash('sha256').update(await readFile(new URL('./soak-verify.mjs', import.meta.url))).digest('hex'),
      previewVerifierSha256: createHash('sha256').update(await readFile(new URL('./soak-preview.mjs', import.meta.url))).digest('hex'),
      attributionVerifierSha256: createHash('sha256').update(await readFile(new URL('./soak-attribution.mjs', import.meta.url))).digest('hex'),
      hostBinarySha256: createHash('sha256').update(await readFile(join(root, 'Soak Host.app/Contents/MacOS/soak-host'))).digest('hex'),
      scenario, diagnosticCase, seconds, operationMs, backgroundSeconds, returns, coalition, hostPid,
    }, null, 2));
    await sample();
    sampling = setInterval(() => {
      if (!stopped && !samplingBusy) samplingTask = sample().catch(stopWithFailure);
    }, 10000);
    monitor = setInterval(() => {
      if (!stopped) monitorTask = consumeNativeEvents().then(() => {
        if (nativeFault) stopWithFailure(nativeFault);
      }).catch(stopWithFailure);
    }, 500);
    await waitFor(`document.querySelector('[role="tab"]')`, 'initial editor', deadline, 'SOAK_TIMEOUT', true);
    await ensureVisible('Initial WebKit visibility (the desktop may be fully occluded)');
    await uiState('Initial editor');
    await snapshot('initial.png', 'Initial editor screenshot');
    await sample();
    if (scenario === 'diagnostics') {
      if (diagnosticCase === 'idle') {
        await event({ event: 'diagnostic_idle', hostPid });
        await pause(Math.max(0, deadline - await activeNow() - 200));
        return;
      }
      if (diagnosticCase === 'page-error') {
        await rpc(`setTimeout(()=>{throw Error('Intentional isolated diagnostic page error')},0); return true`, { label: 'Diagnostic page-error injection' });
        await delay(200);
        await consumeNativeEvents();
        if (!nativeFault) throw new Error('Diagnostic page error was not reported');
        throw nativeFault;
      }
      if (diagnosticCase === 'unresponsive') {
        await rpc('window.__captivaSoak.pending = new Promise(()=>{}); await window.__captivaSoak.pending; return true', { label: 'Intentional unresolved native JS callback' });
        throw new Error('Unresponsive diagnostic unexpectedly returned');
      }
      if (diagnosticCase === 'renderer-blocked') {
        await rpc('const until=performance.now()+15000; while(performance.now()<until){} return true', { label: 'Intentional isolated renderer stall (15 second ceiling)' });
        throw new Error('Blocked renderer unexpectedly returned before timeout');
      }
      if (diagnosticCase === 'host-exit') {
        await rpc('', { action: 'quit', label: 'Intentional isolated host exit' });
        await delay(200);
        throw new Error('Intentional isolated host exit');
      }
      const diagnostics = await collectDiagnostics('requested');
      if (diagnostics.page !== 'captured' || diagnostics.screenshot !== 'captured') throw new Error(`Diagnostic capture incomplete: ${JSON.stringify(diagnostics)}`);
      return;
    }
    if (scenario === 'cycle') {
      for (let doc = 1; doc <= 3; doc++) {
        const fixture = soakFixtureExpectation(await readFile(join(root, `fixtures/soak-${doc}.label`)), doc);
        for (const raster of [fixture.art, fixture.mask]) {
          if (raster.width !== 4096 || raster.height !== 4096) throw new Error(`Fixture soak-${doc} must contain 4096×4096 art and mask`);
        }
        outputFixtures.set(doc, fixture);
      }
      summary.outputFixtures = Object.fromEntries(outputFixtures);
      await event({ event: 'output_fixtures', fixtures: summary.outputFixtures });
    }
    await palette('Open Master', { fixture: 'soak.master' });
    await waitFor(`document.body.innerText.includes('Soak isolated')`, 'isolated master loaded');
    for (let doc = 1; doc <= 3; doc++) {
      await rpc(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'o',metaKey:true,bubbles:true})); return true`, { fixture: `soak-${doc}.label` });
      await activeDocument(doc, `Document ${doc} opened`);
    }
    fixturesReady = true;
    phase = 'fixtures-ready';
    await sample();
    await event({ event: 'fixtures_opened', origin });
    if (scenario === 'background-return') {
      for (let iteration = 1; iteration <= returns; iteration++) {
        for (const view of ['Rendered', 'Can', 'Four-Pack', 'Label']) await palette(view);
        await backgroundReturn(iteration);
        summary.cycles++;
      }
      return;
    }
    let lastCycleMs = operationMs;
    while (await activeNow() + lastCycleMs + 1000 < deadline && !stopped) {
      const cycleStart = await activeNow();
      for (let doc = 1; doc <= 3; doc++) {
        await rpc(`const tab=[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent.trim()==='soak-${doc}'); if(!tab) throw Error('Fixture tab missing: soak-${doc}'); tab.click(); return true`, { label: `Switch to soak-${doc}, cycle ${summary.cycles + 1}` });
        await activeDocument(doc, `After switch, cycle ${summary.cycles + 1}`);
        summary.switches++;
        // Use the same palette commands and export keyboard path as an operator.
        for (const view of ['Rendered', 'Can', 'Four-Pack', 'Label']) {
          await palette(view);
          await pause(1000);
          const state = await rpc(`return {hidden:document.hidden, canvases:[...document.querySelectorAll('canvas')].filter(window.__captivaSoak.visible).map(c=>({width:c.width,height:c.height})), errors:[...document.querySelectorAll('[role="alert"]')].filter(window.__captivaSoak.visible).map(e=>e.textContent)}`);
          await event({ event: 'view', doc, view, ...state });
          if (!state.canvases.some((canvas) => canvas.width > 0 && canvas.height > 0)) throw new Error(`No live preview canvas: ${view}`);
          if (view === 'Label') await labelPreview(`Document ${doc}, cycle ${summary.cycles + 1}`);
          if (state.errors.length) throw new Error(`Preview alert: ${state.errors.join('; ')}`);
          if (doc === 3) {
            await snapshot(`preview-${view.toLowerCase()}.png`, `${view} screenshot`);
          }
        }
        await exportPdf(doc);
      }
      summary.cycles++;
      await backgroundReturn(summary.cycles, Math.max(backgroundSeconds, interval - (await activeNow() - cycleStart) / 1000));
      lastCycleMs = await activeNow() - cycleStart;
      await sample();
      const activeElapsedSeconds = (await activeNow() - started) / 1000;
      await writeFile(join(root, 'summary.json'), JSON.stringify({ ...summary, status: 'running', elapsedSeconds: activeElapsedSeconds, activeElapsedSeconds, awakeElapsedSeconds: (nativeActiveMs - awakeStarted) / 1000, wallElapsedSeconds: (new Date().getTime() - wallStarted) / 1000 }, null, 2));
    }
    if (!summary.cycles && !stopped) throw new Error('Duration too short to complete one representative cycle; allow at least 120 seconds');
    // Preserve finite duration while idle, still sampling and checking responsiveness.
    while (await activeNow() + 500 < deadline && !stopped) { await rpc('return document.readyState'); await pause(Math.min(1000, deadline - await activeNow())); }
    // The final RPC needs headroom, but that must not shorten the requested
    // usable runtime. Finish its remainder with the same sleep-aware clock.
    if (!stopped) await pause(Math.max(0, deadline - await activeNow()));
  } catch (error) {
    summary.failureReason ??= error.code ?? 'SOAK_FAILURE';
    if (error.code === 'SOAK_TIMEOUT') summary.hangs++;
    if (!stopped || (!summary.failures.length && !interruption)) summary.failures.push(error.stack ?? String(error));
  } finally {
    stopped = true;
    stopController.abort();
    clearInterval(sampling);
    clearInterval(monitor);
    await monitorTask;
    try {
      await consumeNativeEvents();
      if (nativeFault) stopWithFailure(nativeFault);
    } catch (error) { stopWithFailure(error); }
    if (summary.failures.length || interruption) {
      try { await diagnosticsOnce(); }
      catch (diagnosticError) { summary.failures.push(`Failure diagnostics: ${diagnosticError.message}`); }
    }
    await samplingTask;
    // Also stop a launch that finishes after cancellation, before its PID was read.
    await writeFile(join(root, 'stop.requested'), interruption ?? 'finished');
    if (hostPid && host?.exitCode === null && host?.signalCode === null) {
      try { process.kill(hostPid, 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') summary.failures.push(`Host cleanup: ${error.message}`); }
    }
    if (host && host.exitCode === null && host.signalCode === null) {
      const exited = new Promise((accept) => host.once('exit', accept));
      const killTimer = setTimeout(() => {
        if (hostPid) {
          try { process.kill(hostPid, 'SIGKILL'); }
          catch (error) { if (error.code !== 'ESRCH') summary.failures.push(`Host forced cleanup: ${error.message}`); }
        }
        host.kill('SIGTERM');
      }, 3000);
      await exited;
      clearTimeout(killTimer);
    }
    process.removeListener('SIGTERM', onTerm);
    process.removeListener('SIGINT', onInt);
    server?.closeAllConnections();
    server?.close();
    try { await consumeNativeEvents(); }
    catch (error) { summary.failures.push(`Native log: ${error.message}`); }
    summary.nativeEvents = nativeCounts;
    for (const message of nativeFailures) if (!summary.failures.some((failure) => failure.includes(message))) summary.failures.push(message);
    for (const trend of [summary.memory.all, summary.memory.postFixtures, ...Object.values(summary.memory.byPhase), ...Object.values(summary.memory.byRole)]) {
      delete trend.sumX; delete trend.sumY; delete trend.sumXX; delete trend.sumXY;
    }
    clockLines?.close();
    clockProcess?.stdin.end();
    clockProcess?.kill('SIGTERM');
    summary.finishedAt = new Date().toISOString();
    summary.elapsedSeconds = Math.max(0, nativeUsableMs - started) / 1000;
    summary.activeElapsedSeconds = summary.elapsedSeconds;
    summary.awakeElapsedSeconds = Math.max(0, nativeActiveMs - awakeStarted) / 1000;
    summary.wallElapsedSeconds = (new Date().getTime() - wallStarted) / 1000;
    summary.stopReason = interruption;
    summary.status = 'completed';
    if (summary.failures.length) summary.status = 'failed';
    else if (interruption) summary.status = 'stopped';
    await writeFile(join(root, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ status: summary.status, report: join(root, 'summary.json'), cycles: summary.cycles, exports: summary.exports.length, elapsedSeconds: summary.elapsedSeconds }));
    if (summary.failures.length) process.exitCode = 1;
    else if (interruption) process.exitCode = interruption === 'SIGINT' ? 130 : 143;
  }
}

if (process.platform !== 'darwin') throw new Error('This monitor requires macOS with an active GUI login, Xcode command-line tools, and installed npm dependencies.');
if (mode === 'stop') {
  const root = resolve(args[1]);
  const job = JSON.parse(await readFile(join(root, 'job.json'), 'utf8'));
  command('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${job.label}`]);
  console.log(`Stopped ${job.label}; report: ${join(root, 'summary.json')}`);
} else if (mode === 'run' || mode === 'start') {
  // Native URL paths preserve repeated separators. Normalize before launch
  // so download receipts match the paths constructed by path.join below.
  const root = resolve(option('prepared', null) ?? await mkdtemp(join(tmpdir(), 'captiva-soak-')));
  console.log(`Report directory: ${root}`);
  if (!option('prepared', null)) await prepare(root);
  else {
    // A prepared root reuses its fixtures/build without rebuilding the app.
    // Always compile this checkout's host so diagnostic fixes are exercised.
    await compileHost(root, join(source, 'scripts/soak-host.swift'));
  }
  if (mode === 'start') {
    // Reused builds may have an older runner. Detach this verifier, not stale
    // snapshot scripts, while keeping the production build and fixtures intact.
    if (option('prepared', null)) {
      for (const name of ['soak.mjs', 'soak-verify.mjs', 'soak-preview.mjs', 'soak-attribution.mjs']) {
        const current = join(source, 'scripts', name);
        const snapshot = join(root, 'snapshot/scripts', name);
        if (resolve(current) !== resolve(snapshot)) await cp(current, snapshot);
      }
    }
    const label = `ee.captiva.soak.${new Date().getTime()}`;
    const plist = join(root, 'launchd.plist');
    const argv = [process.execPath, join(root, 'snapshot/scripts/soak.mjs'), 'run', '--prepared', root, '--seconds', String(seconds), '--interval', String(interval), '--max-rss-mib', String(maxRssMiB), '--max-disk-mib', String(maxDiskMiB), '--operation-timeout', String(operationMs / 1000), '--scenario', scenario, '--background-seconds', String(backgroundSeconds), '--returns', String(returns), '--diagnostic-case', diagnosticCase];
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${argv.map((arg) => `<string>${xml(arg)}</string>`).join('')}</array><key>RunAtLoad</key><true/><key>ProcessType</key><string>Interactive</string><key>StandardOutPath</key><string>${xml(join(root, 'runner.log'))}</string><key>StandardErrorPath</key><string>${xml(join(root, 'runner-stderr.log'))}</string></dict></plist>`);
    await writeFile(join(root, 'job.json'), JSON.stringify({ label, plist, root }));
    command('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, plist]);
    console.log(`Detached finite ${seconds / 3600}h run started by launchd (${label}).\nReport: ${join(root, 'summary.json')}\nStop: node ${join(source, 'scripts/soak.mjs')} stop ${root}\nKeep this GUI login active. Logging out ends native WebKit; launchd does not restart the job.`);
  } else await run(root);
} else throw new Error('Usage: node scripts/soak.mjs run|start [--hours 8|--seconds 120] [--scenario cycle|background-return|diagnostics] [--background-seconds 35] [--returns 1] [--diagnostic-case capture|page-error|unresponsive|renderer-blocked|host-exit|idle] [--interval 90] [--max-rss-mib 6144] [--max-disk-mib 4096] [--operation-timeout 90], or stop REPORT_DIRECTORY');
