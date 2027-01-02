// @vitest-environment happy-dom
// Checkout-only authors supplement the matrix with real portable/recovery paths.
import "fake-indexeddb/auto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, it } from "vitest";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { LabelFile, Master } from "../src/model/layers";
import type { LabelAssets } from "../src/labelfile";
import { resolveLayers } from "../src/model/resolveLayers";
import { repairUsageLabel } from "../src/model/masterUsageRepair";
import { buildPortableProject, readPortableProject } from "../src/portableProject";
import { dropRecovery, earlierSnapshots, keepRecovery } from "../src/recovery";
import { compatibilityCorpus, digest, fingerprint } from "./fixtures/upgradeCorpus";

const directory = process.env.UPGRADE_MATRIX_DIR;

it("retains approvals and the old-reader guard in portable projects and joined crash recovery", async () => {
  const source = compatibilityCorpus(true).find(record => record.id === "approval")!;
  const before = structuredClone(source);
  const manifests: unknown[] = [];
  function record(id: string, master: Master, label: LabelFile, assets: LabelAssets, masterBytes: Uint8Array, labelBytes: Uint8Array): void {
    expect(unpackMaster(masterBytes)).toEqual({ master, assets });
    expect(unpackLabel(labelBytes)).toEqual({ label, assets });
    expect(JSON.parse(strFromU8(unzipSync(labelBytes)["label.json"])).formatVersion).toBe(4);
    if (!directory) return;
    const files = { master: join("authors", "checkout", `${id}.master`), label: join("authors", "checkout", `${id}.label`) };
    writeFileSync(join(directory, files.master), masterBytes);
    writeFileSync(join(directory, files.label), labelBytes);
    manifests.push({ id, writer: "checkout", modern: true, features: ["print approval", id], files,
      sourceSha256: { master: digest(masterBytes), label: digest(labelBytes) },
      expected: { master: fingerprint({ model: master, assets }), label: fingerprint({ model: label, assets }) },
      resolved: fingerprint(resolveLayers(master, label.enabledVariants, label.values, label.overrides)),
    });
  }

  const portable = await buildPortableProject({ master: source.master, label: source.label, masterAssets: {}, labelAssets: {} }, "approved");
  const files = unzipSync(portable);
  const master = unpackMaster(files["approved.master"]).master;
  const label = { ...source.label, masterId: master.id, masterHint: "./approved.master" };
  record("approval-portable", master, label, {}, files["approved.master"], files["approved.label"]);
  const repairedLabel = { ...source.label, masterHint: "./relinked.master" };
  const v3 = zipSync({ "label.json": strToU8(JSON.stringify(source.label)) });
  const repaired = repairUsageLabel(v3, source.master.id, source.label.masterHint!, repairedLabel.masterHint);
  record("approval-repair", source.master, repairedLabel, {}, packMaster(source.master, {}), repaired);

  const imported = await readPortableProject(portable);
  expect(imported.label).toEqual({ ...label, masterId: imported.master.id, masterHint: undefined });
  expect(imported.label.approval).toEqual(source.label.approval);

  // Cached art was packed before approval. Its older label.json must not
  // replace the current approved metadata when recovery rejoins the ZIPs.
  const texture = compatibilityCorpus(false).find(item => item.id === "artwork-codes")!.assets.texture!;
  const assets = { texture };
  const key = "approval-compatibility:1";
  try {
    const unapproved = { ...source.label, approval: undefined };
    expect(await keepRecovery(key, { name: "approved.label", savedAt: 1, bytes: packLabel(unapproved, {}) }, {
      ids: [texture], pack: () => packLabel(unapproved, assets),
    })).toBe(true);
    expect(await keepRecovery(key, { name: "approved.label", savedAt: 2, bytes: packLabel(source.label, {}) }, {
      ids: [texture], pack: () => { throw new Error("unchanged art must remain cached"); },
    })).toBe(true);
    const restored = (await earlierSnapshots()).find(snapshot => snapshot.key === key)!;
    record("approval-recovery", source.master, source.label, assets, packMaster(source.master, assets), restored.bytes);
  } finally {
    await dropRecovery(key);
  }
  expect(source).toEqual(before);
  if (directory) {
    const path = join(directory, "checkout-manifest.json");
    const existing: unknown[] = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify([...existing, ...manifests], null, 2));
  }
});
