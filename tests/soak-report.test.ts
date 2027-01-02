import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error Node CLI, no declaration file
import { analyzeSoak } from "../scripts/soak-report.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true }); });

async function analyze(overrides: Record<string, unknown> = {}, sample: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "captiva-report-test-"));
  roots.push(root);
  const exports = [1, 2, 3].map(doc => ({ doc, cycle: 1, verification: "passed", sha256: `file-${doc}`, seconds: 3 }));
  const summary = {
    scenario: "cycle", status: "completed", requestedSeconds: 28800, activeElapsedSeconds: 28800,
    cycles: 1, switches: 3, failures: [], hangs: 0, exports,
    outputBaselines: Object.fromEntries(exports.map(file => [file.doc, file])),
    timing: { displayOffSeconds: 60 }, peakObservedRssMiB: 1200,
    memory: { attributionComplete: true, postFixtures: { slopeMiBPerHour: -1 },
      byRole: Object.fromEntries(["host", "webcontent", "gpu", "networking"].map(role => [role, { slopeMiBPerHour: 0 }])) },
    ...overrides,
  };
  const host: string[] = [];
  const event = (event: string, activeMs: number, displayOffActiveMs: number, label?: string) => {
    host.push(JSON.stringify({ event, clock: { activeMs, displayOffActiveMs }, label, readbackMs: 9 }));
  };
  for (const start of [100, 3000, 6000]) {
    for (const [i, view] of ["Rendered", "Can", "Four-Pack", "Label"].entries()) {
      event("command_started", start + 10 * i, 0, `Select View ${view}`);
      event("command_started", start + 10 * i + 1, 0, `After selecting View ${view}`);
    }
    event("animation_frame", start + 1900, 0);
    event("label_readback_finished", start + 1950, 0);
  }
  event("label_readback_finished", 8500, 0);
  event("command_started", 9000, 0, "Order isolated window back");
  event("command_started", 70300, 60000, "Select View Rendered");
  event("command_started", 70400, 60000, "After selecting View Rendered");
  event("command_started", 70600, 60000, "Select View Label");
  event("command_started", 70620, 60000, "After selecting View Label");
  event("animation_frame", 71200, 60000);
  event("label_readback_finished", 71300, 60000);
  await writeFile(join(root, "summary.json"), JSON.stringify(summary));
  await writeFile(join(root, "host.jsonl"), host.join("\n"));
  const processes = ["host", "gpu", "webcontent", "networking"].map((role, pid) => ({
    pid, role, rssMiB: 25, attribution: { identity: `unique:${pid}:1`, method: "native-proc-pidinfo" },
  }));
  await writeFile(join(root, "telemetry.jsonl"), JSON.stringify({
    phase: "after-background", elapsedSeconds: 71, observedRssMiB: 910,
    processes, excludedWebKit: [], unavailableAttribution: [], ...sample,
  }));
  return analyzeSoak(root);
}

it("counts return-to-frame latency without charging display sleep or mixing in ordinary view checks", async () => {
  const report = await analyze();
  expect(report.qualified).toBe(true);
  expect(report.renderMs.returnToCheckedFrame).toMatchObject({ count: 1, median: 2200 });
  expect(report.renderMs.labelToCheckedFrame).toMatchObject({ count: 3, median: 1870 });
});

it("identifies attribution gaps even when all four known app processes remained present", async () => {
  const report = await analyze({}, {
    time: "2027-01-01T00:01:11Z", unavailableAttribution: [{ pid: 82 }],
    processes: ["host", "gpu", "webcontent", "networking"].map(role => ({ role })),
  });
  expect(report.qualified).toBe(false);
  expect(report.rssMiB.attribution).toMatchObject({ affectedSamples: 1, missingAppRoles: 0, unresolvedPids: [82] });
  expect(report.verified).toBe(3);
});

it("reports native fallback evidence without mislabeling confirmed prior identities as unresolved", async () => {
  const report = await analyze({}, {
    attributionMethods: { "native-proc-pidinfo": 3, "prior-process-identity": 1 },
    processes: [{ role: "host", attribution: { identity: "unique:1:1", method: "prior-process-identity", errors: ["Native lookup denied; prior identity confirmed"] } }],
  });
  expect(report.qualified).toBe(true);
  expect(report.rssMiB.attribution).toMatchObject({
    affectedSamples: 0, priorIdentitySamples: 1, degradedLookupSamples: 1,
    methodProcessSamples: { "native-proc-pidinfo": 3, "prior-process-identity": 1 }, unresolvedProcesses: [],
  });
});

it("counts unrelated and unknown candidates in coverage without treating known app roles as proof of completeness", async () => {
  const report = await analyze({}, {
    unavailableAttribution: [{ pid: 82, rssMiB: 40 }],
    excludedWebKit: [{ pid: 83, rssMiB: 25, coalitionId: "27", attribution: {
      identity: "unique:83:1", method: "native-proc-pidinfo", birthSource: "sysctl-kern-proc-pid",
      errors: ["proc_pidinfo(PROC_PIDTBSDINFO): Operation not permitted (1)"],
    } }],
    attributionCoverage: { complete: true, resolvedCandidatePercent: 100 },
  });
  expect(report.qualified).toBe(false);
  expect(report.rssMiB.attribution).toMatchObject({
    samples: 1, candidateProcessSamples: 6, attributedProcessSamples: 4,
    excludedProcessSamples: 1, unavailableProcessSamples: 1, missingAppRoles: 0,
    birthFallbackProcessSamples: 1, peakUnavailableRssMiB: 40,
    degradedLookupSamples: 1,
  });
  expect(report.rssMiB.attribution.resolvedCandidatePercent).toBeCloseTo(100 * 5 / 6);
});

it("keeps historical unresolved memory unknown instead of reporting zero missing RSS", async () => {
  const report = await analyze({}, { unavailableAttribution: [{ pid: 82 }] });
  expect(report.rssMiB.attribution).toMatchObject({ unmeasuredUnavailableProcessSamples: 1, peakUnavailableRssMiB: null });
  expect(report.qualified).toBe(false);
});

it.each([
  { processes: undefined }, { excludedWebKit: undefined }, { unavailableAttribution: undefined },
  { processes: [] }, { processes: [{ role: "host", attribution: { method: "launchctl" } }] },
])("rejects missing process coverage or PID-only membership despite a complete summary: %j", async sample => {
  const report = await analyze({}, sample);
  expect(report.qualified).toBe(false);
  expect(report.rssMiB.attribution.missingCoverageSamples).toBe(1);
});

it.each([
  { status: "running" }, { status: "stopped" }, { status: "failed" },
  { requestedSeconds: 120, activeElapsedSeconds: 121 }, { activeElapsedSeconds: 28799, wallElapsedSeconds: 31000 },
  { timing: { complete: false } }, { hangs: 1 }, { failures: ["blank canvas"] },
  { cycles: 2 }, { samples: 2 }, { outputBaselines: { 1: { sha256: "different-artwork" } } },
  { peakObservedRssMiB: null }, { memory: { attributionComplete: true, postFixtures: { slopeMiBPerHour: 0 }, byRole: {} } },
])("does not qualify incomplete or inconsistent evidence: %j", async change => {
  expect((await analyze(change)).qualified).toBe(false);
});
