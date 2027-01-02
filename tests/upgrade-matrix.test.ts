// @vitest-environment happy-dom
// This exact probe runs with relative source imports in each independent git export.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import { resolveLayers } from "../src/model/resolveLayers";
import type { LabelFile, Master } from "../src/model/layers";
import type { LabelAssets } from "../src/labelfile";
import { changedPaths, compatibilityCorpus, digest, fingerprint } from "./fixtures/upgradeCorpus";

const directory = process.env.UPGRADE_MATRIX_DIR;
const actor = process.env.UPGRADE_MATRIX_ACTOR!;
const phase = process.env.UPGRADE_MATRIX_PHASE;
type Kind = "master" | "label";
interface RecordManifest {
  id: string;
  writer: string;
  modern: boolean;
  features: string[];
  files: Record<Kind, string>;
  sourceSha256: Record<Kind, string>;
  expected: Record<Kind, unknown>;
  resolved: unknown;
}
interface OpenedRecord {
  model: Master | LabelFile;
  assets: LabelAssets;
  warnings: string[];
}
interface Observation {
  writer: string;
  reader: string;
  id: string;
  kind: Kind;
  modern: boolean;
  features: string[];
  readError?: string;
  saveError?: string;
  readChanges: string[];
  entryChanges: string[];
  resolvedChanges?: string[];
  warnings: string[];
  savedFile?: string;
  sourceSha256: string;
}
const kinds: Kind[] = ["master", "label"];
function writeJson(name: string, value: unknown): void {
  writeFileSync(join(directory!, name), JSON.stringify(value, null, 2));
}
function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(join(directory!, name), "utf8"));
}
function bytes(file: string): Uint8Array {
  return new Uint8Array(readFileSync(join(directory!, file)));
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function entries(data: Uint8Array): unknown {
  return fingerprint(Object.fromEntries(Object.entries(unzipSync(data)).filter(([key]) => !key.endsWith(".json"))));
}
function resolve(master: Master, label: LabelFile): unknown {
  return fingerprint(resolveLayers(master, label.enabledVariants, label.values, label.overrides));
}
function open(kind: Kind, data: Uint8Array): OpenedRecord {
  if (kind === "master") {
    const out = unpackMaster(data);
    const warnings = "warnings" in out && Array.isArray(out.warnings) ? out.warnings : [];
    return { model: out.master, assets: out.assets, warnings };
  }
  const out = unpackLabel(data);
  if (!out.label) throw new Error(`Reader classified v3 label as ${out.v2 ? "v2" : "legacy"}`);
  return { model: out.label, assets: out.assets, warnings: [] };
}
function save(kind: Kind, opened: OpenedRecord): Uint8Array {
  return kind === "master" ? packMaster(opened.model as Master, opened.assets) : packLabel(opened.model as LabelFile, opened.assets);
}
function snapshot(opened: OpenedRecord): unknown {
  return fingerprint({ model: opened.model, assets: opened.assets });
}

it.skipIf(!directory)("measures tagged writers, independent readers, and current reopen after historical saves", () => {
  if (phase === "write") {
    const output = join("authors", actor);
    mkdirSync(join(directory!, output), { recursive: true });
    const manifests: RecordManifest[] = [];
    const failures: string[] = [];
    for (const record of compatibilityCorpus(actor === "checkout")) {
      const files = { master: join(output, `${record.id}.master`), label: join(output, `${record.id}.label`) };
      const expected = { master: fingerprint({ model: record.master, assets: record.assets }), label: fingerprint({ model: record.label, assets: record.assets }) };
      for (const kind of kinds) {
        const data = kind === "master" ? packMaster(record.master, record.assets) : packLabel(record.label, record.assets);
        writeFileSync(join(directory!, files[kind]), data);
        const changes = changedPaths(expected[kind], snapshot(open(kind, data)));
        if (changes.length) failures.push(`${record.id}.${kind}: ${changes.join(", ")}`);
      }
      const master = open("master", bytes(files.master)).model as Master;
      const label = open("label", bytes(files.label)).model as LabelFile;
      const resolved = resolveLayers(master, label.enabledVariants, label.values, label.overrides);
      expect(resolved.errors, `${actor}/${record.id}`).toEqual({});
      const sourceSha256 = { master: digest(bytes(files.master)), label: digest(bytes(files.label)) };
      manifests.push({ id: record.id, writer: actor, modern: record.modern, features: record.features, files, sourceSha256, expected, resolved: fingerprint(resolved) });
    }
    writeJson(`${actor}-manifest.json`, manifests);
    expect(failures, "writer must read its own fixtures without silent data loss").toEqual([]);
    return;
  }

  const actors = readJson<string[]>("actors.json");
  const manifests = actors.flatMap(writer => readJson<RecordManifest[]>(`${writer}-manifest.json`));
  if (phase === "read") {
    const observations: Observation[] = [];
    const failures: string[] = [];
    mkdirSync(join(directory!, "saves", actor), { recursive: true });
    for (const source of manifests) {
      const opened: Partial<Record<Kind, OpenedRecord>> = {};
      for (const kind of kinds) {
        const input = bytes(source.files[kind]);
        const row: Observation = { writer: source.writer, reader: actor, id: source.id, kind, modern: source.modern,
          features: source.features, readChanges: [], entryChanges: [], warnings: [], sourceSha256: digest(input) };
        observations.push(row);
        try {
          opened[kind] = open(kind, input);
          row.warnings = opened[kind].warnings;
          row.readChanges = changedPaths(source.expected[kind], snapshot(opened[kind]));
        } catch (error) {
          row.readError = errorMessage(error);
          continue;
        }
        try {
          const output = save(kind, opened[kind]);
          row.savedFile = join("saves", actor, `${source.writer}-${source.id}.${kind}`);
          writeFileSync(join(directory!, row.savedFile), output);
          row.entryChanges = changedPaths(entries(input), entries(output));
        } catch (error) {
          row.saveError = errorMessage(error);
        }
      }
      if (opened.master && opened.label) {
        const row = observations[observations.length - 1];
        try {
          row.resolvedChanges = changedPaths(source.resolved, resolve(opened.master.model as Master, opened.label.model as LabelFile));
        } catch (error) {
          row.resolvedChanges = [`resolution failed: ${errorMessage(error)}`];
        }
      }
    }
    // Old-reader limitations are measurements. The current reader may not lose
    // historical data or its own modern records; it must also write readable files.
    for (const row of observations) {
      if (actor === "label-lab-v0.1.132" && row.kind === "label" && row.features.includes("print approval")) {
        expect(row.readError, `${row.id}: old reader must refuse approved labels`).toMatch(/newer version of Captiva/);
        expect(row.savedFile, `${row.id}: refusal must not produce a downgraded save`).toBeUndefined();
      }
      if (actor === "checkout" && (row.readError || row.saveError || row.readChanges.length || row.entryChanges.length))
        failures.push(`${row.writer}/${row.id}.${row.kind}: ${JSON.stringify(row)}`);
    }
    writeJson(`${actor}-read.json`, observations);
    expect(failures, "current reader regression (historical limits remain in report)").toEqual([]);
    return;
  }

  expect(phase).toBe("return");
  const rows = actors.flatMap(reader => readJson<Observation[]>(`${reader}-read.json`));
  const returned = rows.map(row => {
    if (!row.savedFile) return { ...row, returnStatus: "not-saved" };
    const source = manifests.find(m => m.writer === row.writer && m.id === row.id)!;
    try {
      const input = bytes(row.savedFile);
      const opened = open(row.kind, input);
      const roundTripChanges = changedPaths(source.expected[row.kind], snapshot(opened));
      const archiveChanges = changedPaths(entries(bytes(source.files[row.kind])), entries(input));
      return { ...row, roundTripChanges, archiveChanges, savedSha256: digest(input),
        returnStatus: roundTripChanges.length || archiveChanges.length ? "loss" : "preserved" };
    } catch (error) {
      return { ...row, returnStatus: "rejected", returnError: errorMessage(error) };
    }
  });
  writeJson("round-trips.json", returned);
  for (const source of manifests) {
    for (const kind of kinds)
      expect(digest(bytes(source.files[kind])), `${source.writer}/${source.id}.${kind}: original retained`).toBe(source.sourceSha256[kind]);
  }
  const baseline = returned.filter(row => row.writer === "checkout" && row.reader === "label-lab-v0.1.132");
  const approvals = baseline.filter(row => row.kind === "label" && row.features.includes("print approval"));
  expect(approvals.length).toBeGreaterThan(0);
  expect(approvals.every(row => row.readError && row.returnStatus === "not-saved")).toBe(true);
  expect(baseline.filter(row => !row.modern && row.returnStatus !== "preserved"),
    "unapproved v3 remains writable by 0.1.132").toEqual([]);
  const current = returned.filter(row => row.reader === "checkout");
  expect(current.filter(row => row.returnStatus !== "preserved"), "current save/reopen regression").toEqual([]);
}, 15000);
