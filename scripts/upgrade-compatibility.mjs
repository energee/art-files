// Real tagged writers/readers in independent git exports, sharing only the
// installed toolchain. No installs, git checkouts/worktrees, or native UI.
// Usage: node scripts/upgrade-compatibility.mjs [release-tag ...]
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baselineRef = "label-lab-v0.1.132";
const requested = process.argv.slice(2);
const refs = [...new Set(requested.length ? [...requested, baselineRef] : [
  "label-lab-v0.1.70", "label-lab-v0.1.97", "label-lab-v0.1.116", baselineRef,
])];
const evidence = mkdtempSync(join(tmpdir(), "captiva-upgrade-"));
const sources = join(evidence, "sources");
const baseline = join(evidence, "baseline");
const matrix = join(evidence, "matrix");
for (const path of [sources, baseline, matrix]) mkdirSync(path);
const stateTest = "tests/upgrade-compatibility.test.ts";
const matrixTest = "tests/upgrade-matrix.test.ts";
const approvalChannelsTest = "tests/upgrade-approval-channels.test.ts";
const corpus = "tests/fixtures/upgradeCorpus.ts";
const actors = [{ id: "checkout", cwd: root, revision: "working checkout (see source hashes)" }];
const provenance = {
  checkout: root, node: process.version,
  dependencySource: "checkout node_modules; NOT historical lockfile installations",
  scope: "real ZIP/model writers, readers, resolution and resave; separate 0.1.132 local-state upgrade/save/reopen probe",
  limits: [
    "No native updater, installed historical bundle, platform filesystem, UI edit/save path, font registration, PDF/PSD or pixel rendering is exercised.",
    "Preserved model/asset bytes do not establish that an old renderer understands newer mask, guide, ink or typography semantics.",
    "The corpus covers v3 releases. Pre-v3 files require the documented 0.1.116 conversion bridge; this matrix does not claim direct pre-v3 compatibility.",
    "Old-reader rejections and silent losses are reported, not waived as successful round-trips. Do not overwrite originals when downgrading.",
    "Approved labels must be refused by 0.1.132 before resave, including portable, repaired and joined recovery labels; unapproved v3 baseline files must round-trip without loss.",
  ],
  checkoutSources: Object.fromEntries(["src/model/files.ts", "src/model/layers.ts", "src/model/resolveLayers.ts", "src/labelfile.ts",
    "src/portableProject.ts", "src/recovery.ts", "src/model/masterUsageRepair.ts", matrixTest, approvalChannelsTest, corpus, stateTest]
    .map(path => [path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex")])),
  actors,
};
function json(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2));
}
function runProbe(test, cwd, name, env) {
  console.log(`\nCompatibility: ${name}`);
  const result = spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", test, "--maxWorkers=1"], {
    cwd, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 16 * 1024 * 1024,
  });
  writeFileSync(join(evidence, `${name}.log`), `${result.stdout ?? ""}${result.stderr ?? ""}`);
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${name} failed (${result.signal ?? result.status}); see ${evidence}/${name}.log`);
}
try {
  for (const ref of refs) {
    const revision = execFileSync("git", ["rev-parse", "--verify", `refs/tags/${ref}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
    const cwd = join(sources, ref);
    mkdirSync(cwd);
    const archive = execFileSync("git", ["archive", revision, "src", "tests", "vite.config.ts", "package.json", "scripts"], {
      cwd: root, maxBuffer: 128 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-", "-C", cwd], { input: archive });
    symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
    mkdirSync(join(cwd, "tests/fixtures"), { recursive: true });
    for (const path of [stateTest, matrixTest, corpus]) copyFileSync(join(root, path), join(cwd, path));
    actors.push({ id: ref, cwd, revision });
  }
  json(join(evidence, "provenance.json"), provenance);
  json(join(matrix, "actors.json"), actors.map(actor => actor.id));
  // Retain the existing real registry/preferences/IndexedDB recovery check.
  const baselineSource = actors.find(actor => actor.id === baselineRef);
  for (const [phase, cwd] of [["release", baselineSource.cwd], ["upgrade", root], ["reopen", root]]) {
    runProbe(stateTest, cwd, `baseline-${phase}`, { UPGRADE_COMPAT_DIR: baseline, UPGRADE_COMPAT_PHASE: phase });
  }
  for (const actor of actors) {
    runProbe(matrixTest, actor.cwd, `${actor.id}-write`, {
      UPGRADE_MATRIX_DIR: matrix, UPGRADE_MATRIX_PHASE: "write", UPGRADE_MATRIX_ACTOR: actor.id,
    });
  }
  runProbe(approvalChannelsTest, root, "checkout-approval-channels", { UPGRADE_MATRIX_DIR: matrix });
  for (const actor of actors) {
    runProbe(matrixTest, actor.cwd, `${actor.id}-read`, {
      UPGRADE_MATRIX_DIR: matrix, UPGRADE_MATRIX_PHASE: "read", UPGRADE_MATRIX_ACTOR: actor.id,
    });
  }
  runProbe(matrixTest, root, "checkout-return", {
    UPGRADE_MATRIX_DIR: matrix, UPGRADE_MATRIX_PHASE: "return", UPGRADE_MATRIX_ACTOR: "checkout",
  });
  const rows = JSON.parse(readFileSync(join(matrix, "round-trips.json"), "utf8"));
  const summary = [];
  for (const writer of actors) {
    for (const reader of actors) {
      const pair = rows.filter(row => row.writer === writer.id && row.reader === reader.id);
      summary.push({ writer: writer.id, reader: reader.id, files: pair.length,
        readRejected: pair.filter(row => row.readError).length,
        silentReadChanges: pair.filter(row => row.readChanges.length && !row.warnings.length).length,
        saveFailures: pair.filter(row => row.saveError).length,
        returnRejected: pair.filter(row => row.returnStatus === "rejected").length,
        roundTripLosses: pair.filter(row => row.returnStatus === "loss").length,
        resolutionChanges: pair.filter(row => row.resolvedChanges?.length).length,
      });
    }
  }
  const limits = rows.filter(row => row.readError || row.saveError || row.returnStatus !== "preserved" || row.resolvedChanges?.length);
  const approvalGuards = rows.filter(row => row.writer === "checkout" && row.reader === baselineRef
    && row.kind === "label" && row.features.includes("print approval"));
  json(join(evidence, "report.json"), { assertionsPassed: true, originalsRetained: true, provenance, summary, approvalGuards, limits });
  console.log("\nWriter -> reader: files / rejected reads / silent changes / round-trip losses / rejected returns / resolution changes");
  for (const row of summary) console.log(`${row.writer} -> ${row.reader}: ${row.files} / ${row.readRejected} / ${row.silentReadChanges} / ${row.roundTripLosses} / ${row.returnRejected} / ${row.resolutionChanges}`);
  console.log(`\nCurrent-reader and state-upgrade assertions passed. ${limits.length} limited/lossy observations; inspect report.json, not a blanket downgrade guarantee.`);
} finally {
  rmSync(sources, { recursive: true, force: true });
  console.log(`Compatibility evidence retained at ${evidence}`);
}
