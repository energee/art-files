// Scoped fault probes, not a mutation score. No shared source or git writes.
// Run: node scripts/mutation-persistence-print.mjs
// Evidence (JSON and complete Vitest logs) stays in the printed temp directory.
import { cpSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "art-files-mutations-"));
for (const path of ["src", "tests", "scripts", "package.json", "vite.config.ts", "tsconfig.json"])
  cpSync(join(root, path), join(scratch, path), { recursive: true });
symlinkSync(realpathSync(join(root, "node_modules")), join(scratch, "node_modules"), "dir");
const groups = {
  save: ["tests/use-project-save-dom.test.tsx"],
  recovery: ["tests/recovery.test.ts"],
  "recovery-open": ["tests/recovery-open-dom.test.tsx", "-t", "immediate takeover|rechecks availability"],
  migration: ["tests/model-convert.test.ts", "tests/custom-layers.test.ts"],
  print: ["tests/pdf-build.test.ts", "-t", "printer boxes and provenance"],
};
const mutants = [
  ["save-parallel-writes", "save", "src/useProjectSave.ts", "last.current = last.current.then(turn, turn);", "last.current = turn();"],
  ["save-false-success-after-failure", "save", "src/useProjectSave.ts", "onError(t(\"Could not save label: {{error}}\", { error: errMsg(err) }));\n      return false;", "onError(t(\"Could not save label: {{error}}\", { error: errMsg(err) }));\n      return true;"],
  ["save-steals-open-binding", "save", "src/useProjectSave.ts", "if (binds.current !== bindsAtStart) return false;", "if (false) return false;"],
  ["recovery-parallel-drop", "recovery", "src/recovery.ts", "const done = writes.then(operation, operation);", "const done = operation();"],
  ["recovery-art-cache-before-commit", "recovery", "src/recovery.ts", "const kept = await run(\"readwrite\", (s) => {", "if (packed && art) committedArt.set(key, art.ids);\n    const kept = await run(\"readwrite\", (s) => {"],
  ["recovery-rebind-newer-file", "recovery", "src/recovery.ts", "version.modifiedAt === snap.fileVersion.modifiedAt", "version.modifiedAt !== null"],
  ["recovery-rebind-replaced-content", "recovery", "src/recovery.ts", "version.digest === snap.fileVersion.digest", "true"],
  ["recovery-rebind-stale-claim", "recovery-open", "src/useDocumentOpening.tsx", "rebound = rebound && (recoveredPath?.available?.() ?? true);", "rebound = rebound;"],
  ["recovery-loses-takeover-baseline", "recovery-open", "src/useDocumentOpening.tsx", "fileVersion: bound?.version, master: recoveredMaster,", "fileVersion: undefined, master: recoveredMaster,"],
  ["migration-loses-bench-rename", "migration", "src/model/convert.ts", "dormant[v3Id(fid)] = String(v);", "dormant[fid] = String(v);"],
  ["migration-keeps-percent", "migration", "src/model/convert.ts", "layer.input === \"number\" ? stripPercent(s) : s", "s"],
  ["migration-legacy-qr-default", "migration", "src/model/convert.ts", "ecLevel: q.ecLevel ?? \"M\"", "ecLevel: q.ecLevel ?? \"L\""],
  ["migration-silently-drops-boolean", "migration", "src/model/convert.ts", "warnings.push(`Value for \"${layer.id}\" is on/off, which no v3 layer takes; dropped.`);", "/* omitted warning */"],
  ["print-trim-origin", "print", "src/pdf/build.ts", "added.setTrimBox(L.ART.x, L.ART.y, L.ART.w, L.ART.h);", "added.setTrimBox(0, 0, L.ART.w, L.ART.h);"],
  ["print-bleed-is-trim", "print", "src/pdf/build.ts", "added.setBleedBox(0, 0, L.PAGE.w, L.PAGE.h);", "added.setBleedBox(0, 0, L.ART.w, L.ART.h);"],
];
const results = [];
function run(id, group, mutant = false) {
  const result = spawnSync(process.execPath, [join(scratch, "node_modules/vitest/vitest.mjs"), "run", ...groups[group], "--maxWorkers=1", "--no-file-parallelism"], {
    cwd: scratch, encoding: "utf8", timeout: 25000, env: { ...process.env, NO_COLOR: "1" },
  });
  const log = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  writeFileSync(join(scratch, `${id}.log`), log);
  // A transform/import failure is not evidence that an assertion killed a fault.
  const assertionFailure = /AssertionError:|expected .* to /s.test(log) && /[1-9]\d* failed/.test(log);
  const status = result.error || result.signal ? "error" : result.status === 0 ? (mutant ? "survived" : "green") : mutant && assertionFailure ? "killed" : "error";
  const row = { id, group, status, exitCode: result.status, log: join(scratch, `${id}.log`) };
  results.push(row);
  console.log(`${id}: ${status}`);
  return status;
}
console.log(`Isolated source and evidence: ${scratch}`);
let controlsGreen = true;
for (const group of Object.keys(groups)) if (run(`control-${group}`, group) !== "green") controlsGreen = false;
if (controlsGreen) {
  for (const [id, group, path, before, after] of mutants) {
    const target = join(scratch, path);
    const original = readFileSync(target, "utf8");
    if (original.split(before).length !== 2) {
      results.push({ id, group, status: "anchor-error" });
      console.log(`${id}: anchor-error`);
      continue;
    }
    try {
      writeFileSync(target, original.replace(before, after));
      run(id, group, true);
    } finally {
      writeFileSync(target, original);
    }
  }
  for (const group of Object.keys(groups)) run(`restored-control-${group}`, group);
}
writeFileSync(join(scratch, "results.json"), JSON.stringify(results, null, 2) + "\n");
process.exitCode = results.some((r) => !["green", "killed"].includes(r.status)) ? 1 : 0;
