import { expect, it, vi } from "vitest";
// @ts-expect-error Node CLI helper, no declaration file
import { createSoakAttributor, parseSoakProcesses, verifySoakProcessSnapshot } from "../scripts/soak-attribution.mjs";

const coalition = { id: "19" };
const launchedAt = "Fri Jan  1 21:21:11 2027";
const executable = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU";
const process = (pid = 82) => ({ pid, ppid: 1, launchedAt, executable, role: "gpu", rssMiB: 25, cpu: 0 });
const native = (pid = 82, overrides = {}) => ({ pid, identity: `unique:${pid}:1`, startSeconds: Date.parse(`${launchedAt} GMT`) / 1000, executable, coalitionId: "19", errors: [], ...overrides });
const denied = () => vi.fn().mockRejectedValue(new Error("launchctl: Operation not permitted"));

it("selects only the isolated host and WebKit candidates, retaining their measured RSS and roles", () => {
  const rows = [
    `12 1 2048 1.2 ${launchedAt} /private/Soak Host.app/Contents/MacOS/soak-host`,
    `82 1 25600 0.0 ${launchedAt} ${executable}`,
    `83 12 9000 0.0 ${launchedAt} /Applications/Other.app/Contents/MacOS/Other`,
  ].join("\n");
  expect(parseSoakProcesses(rows, 12)).toEqual([
    expect.objectContaining({ pid: 12, role: "host", rssMiB: 2 }),
    expect.objectContaining({ pid: 82, role: "gpu", rssMiB: 25 }),
  ]);
});

it("attributes native coalition matches and excludes another app without per-pid launchctl calls", async () => {
  const lookup = denied();
  const result = await createSoakAttributor()([process(), process(83)], [native(), native(83, { coalitionId: "27" })], coalition, lookup);
  expect(result.attributed).toEqual([expect.objectContaining({ pid: 82, rssMiB: 25, attribution: expect.objectContaining({ method: "native-proc-pidinfo" }) })]);
  expect(result.excluded).toEqual([expect.objectContaining({ pid: 83, coalitionId: "27" })]);
  expect(result.unavailable).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("matches a real canonical Cryptex path without treating arbitrary executable suffixes as aliases", async () => {
  const canonicalExecutable = `/System/Volumes/Preboot/Cryptexes/OS${executable}`;
  const lookup = denied();
  const result = await createSoakAttributor()([{ ...process(), canonicalExecutable }], [native(82, { executable: canonicalExecutable })], coalition, lookup);
  expect(result.attributed[0]).toMatchObject({ pid: 82, executable, canonicalExecutable });
  expect(result.unavailable).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("reuses prior confirmed native identities for both app and excluded processes, keeping denial evidence", async () => {
  const attribute = createSoakAttributor();
  const lookup = denied();
  await attribute([process(), process(83)], [native(), native(83, { coalitionId: "27" })], coalition, lookup);
  const error = "native coalition lookup denied";
  const result = await attribute([process(), process(83)], [native(82, { coalitionId: undefined, errors: [error] }), native(83, { coalitionId: undefined, errors: [error] })], coalition, lookup);
  expect(result.attributed[0].attribution).toMatchObject({ method: "prior-process-identity", errors: [error] });
  expect(result.excluded[0]).toMatchObject({ coalitionId: "27", attribution: { method: "prior-process-identity" } });
  expect(result.methods).toEqual({ "prior-process-identity": 2 });
  expect(result.unavailable).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it.each(["unique:82:2", "birth:1798838471:2"])("does not transfer ownership across a reused PID or exec generation: %s", async identity => {
  const attribute = createSoakAttributor();
  const lookup = denied();
  await attribute([process()], [native()], coalition, lookup);
  const result = await attribute([process()], [native(82, { identity, coalitionId: undefined })], coalition, lookup);
  expect(result.attributed).toEqual([]);
  expect(result.unavailable).toEqual([expect.objectContaining({ pid: 82, identity: expect.stringContaining(identity), errors: ["launchctl: Operation not permitted"] })]);
});

it("uses fresh native membership instead of cached ownership", async () => {
  const attribute = createSoakAttributor();
  const lookup = denied();
  await attribute([process()], [native()], coalition, lookup);
  const result = await attribute([process()], [native(82, { coalitionId: "27" })], coalition, lookup);
  expect(result.attributed).toEqual([]);
  expect(result.excluded[0]).toMatchObject({ pid: 82, coalitionId: "27" });
});

it("drops prior identities after they disappear from a process snapshot", async () => {
  const attribute = createSoakAttributor();
  const lookup = denied();
  await attribute([process()], [native()], coalition, lookup);
  await attribute([], [], coalition, lookup);
  const result = await attribute([process()], [native(82, { coalitionId: undefined })], coalition, lookup);
  expect(result.unavailable).toHaveLength(1);
  expect(result.attributed).toEqual([]);
});

it("falls back to launchctl and retains its confirmed ownership for the same native identity", async () => {
  const attribute = createSoakAttributor();
  const lookup = vi.fn().mockResolvedValue(coalition);
  const record = native(82, { coalitionId: undefined, errors: ["native flavor unavailable"] });
  const first = await attribute([process()], [record], coalition, lookup, undefined, vi.fn().mockResolvedValue(record));
  const second = await attribute([process()], [record], coalition, denied());
  expect(first.attributed[0].attribution.method).toBe("launchctl");
  expect(second.attributed[0].attribution.method).toBe("prior-process-identity");
  expect(lookup).toHaveBeenCalledExactlyOnceWith(82);
});

it.each([
  { startSeconds: 0 }, { startSeconds: undefined }, { executable: "/different/WebKit.framework/helper" }, { identity: undefined },
])("does not mix native observations with a mismatched or vanished ps process: %j", async change => {
  const lookup = vi.fn().mockResolvedValue(coalition);
  const result = await createSoakAttributor()([process()], [native(82, change)], coalition, lookup);
  expect(result.attributed).toEqual([]);
  expect(result.unavailable[0].errors).toContain("Native identity did not match the ps process snapshot");
  expect(lookup).not.toHaveBeenCalled();
});

it("does not turn a whole-helper failure into a zero-RSS or silently complete sample", async () => {
  const result = await createSoakAttributor()([process()], [], coalition, denied(), "native helper unavailable");
  expect(result.attributed).toEqual([]);
  expect(result.unavailable[0].errors).toEqual(["native helper unavailable", "Native identity did not match the ps process snapshot"]);
  expect(result.coverage).toMatchObject({ complete: false, unavailableProcesses: 1, unavailableRssMiB: 25 });
  expect(result.nativeFailure).toBe("native helper unavailable");
});

it("never accepts or caches PID-only ownership when the native identity source is unavailable", async () => {
  const attribute = createSoakAttributor();
  const lookup = vi.fn().mockResolvedValue(coalition);
  const first = await attribute([process()], [], coalition, lookup, "native helper unavailable");
  const result = await attribute([process()], [], coalition, denied(), "native helper unavailable");
  expect(first.attributed).toEqual([]);
  expect(result.attributed).toEqual([]);
  expect(result.unavailable).toHaveLength(1);
  expect(lookup).not.toHaveBeenCalled();
});

it("keeps an unknown helper unresolved even alongside all four known app roles", async () => {
  const known = ["host", "webcontent", "gpu", "networking"].map((role, index) => ({ ...process(index + 1), role }));
  const result = await createSoakAttributor()([...known, process()], [...known.map(row => native(row.pid)), native(82, { coalitionId: undefined })], coalition, denied());
  expect(result.attributed.map((row: { role: string }) => row.role)).toEqual(["host", "webcontent", "gpu", "networking"]);
  expect(result.unavailable).toEqual([expect.objectContaining({ pid: 82, role: "gpu", rssMiB: 25 })]);
  expect(result.coverage).toEqual({
    candidateProcesses: 5, attributedProcesses: 4, excludedProcesses: 0, unavailableProcesses: 1,
    unavailableRssMiB: 25, resolvedCandidatePercent: 80, complete: false,
  });
});

it("resolves a cross-user BSD denial using independently verified sysctl birth evidence, including unrelated candidates", async () => {
  const error = "proc_pidinfo(PROC_PIDTBSDINFO): Operation not permitted (1)";
  const records = [
    native(82, { birthSource: "sysctl-kern-proc-pid", errors: [error] }),
    native(83, { birthSource: "sysctl-kern-proc-pid", coalitionId: "27", errors: [error] }),
  ];
  const lookup = denied();
  const result = await createSoakAttributor()([process(), process(83)], verifySoakProcessSnapshot(records, records), coalition, lookup);
  expect(result.attributed[0].attribution).toMatchObject({ birthSource: "sysctl-kern-proc-pid", errors: [error] });
  expect(result.excluded[0]).toMatchObject({ pid: 83, coalitionId: "27", attribution: { birthSource: "sysctl-kern-proc-pid", errors: [error] } });
  expect(result.coverage).toMatchObject({ candidateProcesses: 2, attributedProcesses: 1, excludedProcesses: 1, resolvedCandidatePercent: 100, complete: true });
  expect(lookup).not.toHaveBeenCalled();
});

it.each([
  { identity: "unique:replacement:1" }, { identity: undefined },
  { executable: "/different/helper" }, { startSeconds: 0 },
])("keeps a process replaced or unverifiable across the RSS snapshot unresolved: %j", async change => {
  const lookup = denied();
  const records = verifySoakProcessSnapshot([native()], [native(82, change)]);
  const result = await createSoakAttributor()([process()], records, coalition, lookup);
  expect(result.attributed).toEqual([]);
  expect(result.excluded).toEqual([]);
  expect(result.unavailable[0].errors).toContain("Process identity changed or became unavailable across the ps memory snapshot");
  expect(result.coverage).toMatchObject({ complete: false, resolvedCandidatePercent: 0 });
  expect(lookup).not.toHaveBeenCalled();
});

it("does not infer ownership for a candidate that appeared after native snapshot discovery", async () => {
  const records = verifySoakProcessSnapshot([], [native()]);
  const result = await createSoakAttributor()([process()], records, coalition, denied());
  expect(result.attributed).toEqual([]);
  expect(result.unavailable).toEqual([expect.objectContaining({ pid: 82, rssMiB: 25 })]);
});

it.each([
  { identity: "unique:replacement:1" }, { identity: undefined },
  { executable: "/different/helper" }, { startSeconds: 0 },
])("rejects launchctl membership if the PID changes or becomes unverifiable during lookup: %j", async change => {
  const attribute = createSoakAttributor();
  const record = native(82, { coalitionId: undefined });
  const lookup = vi.fn().mockResolvedValue(coalition);
  const result = await attribute([process()], [record], coalition, lookup, undefined, vi.fn().mockResolvedValue({ ...record, ...change }));
  expect(result.attributed).toEqual([]);
  expect(result.unavailable[0].errors).toContain("Process identity changed or became unavailable during launchctl attribution");
  const next = await attribute([process()], [record], coalition, denied());
  expect(next.attributed).toEqual([]);
  expect(next.unavailable).toHaveLength(1);
});

it("rejects conflicting native and launchctl coalition evidence for the same process", async () => {
  const record = native(82, { coalitionId: undefined });
  const result = await createSoakAttributor()([process()], [record], coalition, vi.fn().mockResolvedValue(coalition),
    undefined, vi.fn().mockResolvedValue({ ...record, coalitionId: "27" }));
  expect(result.attributed).toEqual([]);
  expect(result.excluded).toEqual([]);
  expect(result.unavailable[0].errors).toContain("Native coalition disagreed with launchctl attribution");
});

it("does not treat an empty candidate snapshot as complete attributed memory", async () => {
  const result = await createSoakAttributor()([], [], coalition, denied());
  expect(result.coverage).toMatchObject({ candidateProcesses: 0, resolvedCandidatePercent: null, complete: false });
});
