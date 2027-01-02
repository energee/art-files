// @vitest-environment happy-dom
// Run through scripts/upgrade-compatibility.mjs: the same probe executes first
// against an independent git export, then twice against the checkout. v8 keeps
// the stored Uint8Arrays intact across those fresh processes.
import "fake-indexeddb/auto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import { resolveLayers } from "../src/model/resolveLayers";
import { lolevMaster, LOGO_ASSET } from "./fixtures/lolevMaster";
import { cacheMaster, cachedMaster, RECOVERY_STORE, run } from "../src/masterCache";
import { rememberMaster, resolveDefaultMaster, resolveLabelMaster, masterIndex } from "../src/masters";
import { canRebind, dropRecovery, earlierSnapshots, keepRecovery, recoveryKey } from "../src/recovery";
import { addColor, loadRenderSettings, saveRenderSettings, setSwatches, type RenderSettings } from "../src/settings";
import type { LabelFile, Layer, Master } from "../src/model/layers";
import type { LabelAssets } from "../src/labelfile";
import { changedPaths, compatibilityCorpus, fingerprint } from "./fixtures/upgradeCorpus";

const directory = process.env.UPGRADE_COMPAT_DIR;
const phase = process.env.UPGRADE_COMPAT_PHASE;
type Stored = {
  storage: Record<string, string>;
  stores: Record<string, [IDBValidKey, unknown][]>;
  master: Master;
  label: LabelFile;
  assets: LabelAssets;
  recovered: LabelFile;
  editedMaster: Master;
  render: RenderSettings;
  resolved: { layers: Layer[]; warnings: string[]; errors: Record<string, string> };
};
const resolveLabel = (master: Master, label: LabelFile) =>
  resolveLayers(master, label.enabledVariants, label.values, label.overrides);
async function dump(name: string, expected: Omit<Stored, "storage" | "stores">) {
  const storage: Stored["storage"] = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    storage[key] = localStorage.getItem(key)!;
  }
  const stores: Stored["stores"] = {};
  for (const store of ["masters", RECOVERY_STORE]) {
    const keys = await run("readonly", s => s.getAllKeys(), store);
    expect(keys).not.toBeNull();
    stores[store] = [];
    for (const key of keys!) stores[store].push([key, await run("readonly", s => s.get(key), store)]);
  }
  writeFileSync(join(directory!, name), serialize({ ...expected, storage, stores }));
}

async function restore(stored: Stored) {
  localStorage.clear();
  for (const [key, value] of Object.entries(stored.storage)) localStorage.setItem(key, value);
  for (const [store, rows] of Object.entries(stored.stores)) {
    for (const [key, value] of rows) {
      expect(await run("readwrite", s => s.put(value, key), store)).not.toBeNull();
    }
  }
}

it.skipIf(!directory)("preserves release-authored files, recovery, master library and preferences across upgrade and save/reopen", async () => {
  if (phase === "release") {
    const png = new PNG({ width: 2, height: 2 });
    png.data.set([255, 24, 64, 255, 2, 140, 37, 255, 0, 0, 0, 0, 255, 255, 255, 128]);
    const image = new Uint8Array(PNG.sync.write(png));
    const assets: LabelAssets = {
      texture: { name: "Été artwork.png", bytes: image },
      mask: { name: "White Ink.png", bytes: image },
      customImages: { [LOGO_ASSET]: { name: "laurel.svg", bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M0 0H8V8H0Z" fill="#f00"/></svg>') } },
    };
    const master = { ...lolevMaster(), id: "upgrade-0.1.132", name: "Été production master" };
    const label: LabelFile = {
      formatVersion: 3, masterId: master.id, masterHint: "./Été.master", enabledVariants: [],
      values: { name: [{ text: "Été IPA", fill: "#F3CD80", layer: "metallic" }], abv: "6.25" },
      overrides: { name: { x: 101.125 } },
      dormant: { values: { retired: "Keep this value" }, variants: ["old-collab"] },
    };
    const editedMaster = { ...master, name: "Unsaved master adjustment" };
    const recovered = { ...label, values: { ...label.values, name: "Recovered unsaved IPA" } };
    const masterBytes = packMaster(master, assets);
    const packed = packLabel(label, assets);
    writeFileSync(join(directory!, "release.master"), masterBytes);
    writeFileSync(join(directory!, "release.label"), packed);
    await rememberMaster(master, "Été.master", masterBytes, { applied: true });
    const render = { cornerRadius: 2.125, edgeSoftness: 0.35, dpi: 600, bleedIn: 0.0625, twoFilePdfExport: true, cmykPdf: true };
    saveRenderSettings(render);
    setSwatches(() => ["#b58b3c", "#123456"]);
    const snapshot = {
      name: "Été.label", bytes: packLabel(recovered, {}), savedAt: 100,
      filePath: "/production/Été.label", fileModifiedAt: 42,
      master: { edited: packMaster(editedMaster, {}), base: packMaster(master, {}) },
    };
    expect(await keepRecovery(recoveryKey(1), snapshot, { ids: [image], pack: () => packed })).toBe(true);
    expect(await keepRecovery(recoveryKey(2), { ...snapshot, bytes: packLabel(recovered, assets), savedAt: 101 })).toBe(true);
    const resolved = resolveLabel(master, label);
    expect(resolved.errors).toEqual({});
    await dump("release-state.bin", { master, label, assets, recovered, editedMaster, render, resolved });
    return;
  }

  expect(["upgrade", "reopen"]).toContain(phase);
  const stateFile = phase === "upgrade" ? "release-state.bin" : "checkout-state.bin";
  const stored: Stored = deserialize(readFileSync(join(directory!, stateFile)));
  await restore(stored);
  const prefix = phase === "upgrade" ? "release" : "checkout";
  const opened = unpackLabel(new Uint8Array(readFileSync(join(directory!, `${prefix}.label`))));
  expect(opened.label).toEqual(stored.label);
  expect(opened.assets).toEqual(stored.assets);
  expect(unpackMaster(new Uint8Array(readFileSync(join(directory!, `${prefix}.master`)))))
    .toEqual({ master: stored.master, assets: stored.assets });
  expect(resolveLabel(stored.master, opened.label!)).toEqual(stored.resolved);
  expect(loadRenderSettings()).toEqual(stored.render);
  expect(JSON.parse(localStorage.getItem("labellab.swatches")!)).toEqual(phase === "upgrade"
    ? ["#b58b3c", "#123456"] : ["#b58b3c", "#123456", "#abcdef"]);
  expect(masterIndex()[stored.master.id].name).toBe(stored.master.name);
  expect(unpackMaster((await cachedMaster(stored.master.id))!)).toEqual({ master: stored.master, assets: stored.assets });
  expect(await resolveLabelMaster(stored.master.id, stored.label.masterHint)).toMatchObject({ master: stored.master, assets: stored.assets });
  expect(await resolveDefaultMaster()).toMatchObject({ master: stored.master, assets: stored.assets });

  const snapshots = await earlierSnapshots();
  expect(snapshots).toHaveLength(phase === "upgrade" ? 2 : 1);
  for (const snapshot of snapshots) {
    expect(unpackLabel(snapshot.bytes)).toEqual({ label: stored.recovered, assets: stored.assets });
    expect(unpackMaster(snapshot.master!.edited).master).toEqual(stored.editedMaster);
    expect(unpackMaster(snapshot.master!.base).master.id).toBe(stored.master.id);
    // These released snapshots contain only mtime. Their work is intact, but
    // reopening must not turn that legacy metadata into overwrite permission.
    const version = { digest: "a".repeat(64), modifiedAt: 42 };
    expect(canRebind(snapshot, version, [])).toBe(false);
    expect(canRebind(snapshot, { ...version, modifiedAt: 43 }, [])).toBe(false);
    expect(canRebind(snapshot, version, [snapshot.filePath!])).toBe(false);
  }
  if (phase === "reopen") return;

  // Save actual edits with the checkout writer, then reopen in a third process.
  const master = { ...stored.master, name: "Saved after upgrade" };
  const label = { ...stored.label, values: { ...stored.label.values, abv: "7.125" } };
  const masterBytes = packMaster(master, stored.assets);
  writeFileSync(join(directory!, "checkout.master"), masterBytes);
  writeFileSync(join(directory!, "checkout.label"), packLabel(label, opened.assets));
  await cacheMaster(master.id, masterBytes);
  await rememberMaster(master, "Été.master", masterBytes, { applied: true });
  const render = { ...stored.render, dpi: 450 };
  saveRenderSettings(render);
  setSwatches(current => addColor(current, "#ABCDEF"));
  // Save removes the prior crash records; subsequent editing creates a new one.
  for (const snapshot of snapshots) await dropRecovery(snapshot.key);
  expect(await earlierSnapshots()).toEqual([]);
  const previous = snapshots[0];
  expect(await keepRecovery(recoveryKey(3), {
    name: previous.name, bytes: packLabel(stored.recovered, {}), savedAt: 102,
    filePath: previous.filePath, fileModifiedAt: previous.fileModifiedAt, master: previous.master,
  }, { ids: [stored.assets], pack: () => packLabel(stored.recovered, stored.assets) })).toBe(true);
  await dump("checkout-state.bin", { ...stored, master, label, render, resolved: resolveLabel(master, label) });
}, 15000);

describe.skipIf(phase === "release")("compatibility corpus and loss measurement", () => {
  it.each(compatibilityCorpus(true))("preserves $id model, embedded assets and resolvability in the checkout", record => {
    const master = unpackMaster(packMaster(record.master, record.assets));
    const label = unpackLabel(packLabel(record.label, record.assets));
    expect(fingerprint(master)).toEqual(fingerprint({ master: record.master, assets: record.assets }));
    expect(fingerprint(label)).toEqual(fingerprint({ label: record.label, assets: record.assets }));
    expect(resolveLabel(master.master, label.label!).errors).toEqual({});
  });

  it("detects silent metadata loss and reordered variants without treating object key order as loss", () => {
    const before = { approval: { artwork: "a".repeat(64) }, dormant: { variantOrder: ["collab", "seasonal"] }, values: { abv: "6.25", name: "Été" } };
    const after = { values: { name: "Été", abv: "6.25" }, dormant: { variantOrder: ["seasonal", "collab"] } };
    expect(changedPaths(fingerprint(before), fingerprint(after))).toEqual([
      "/approval", "/dormant/variantOrder/0", "/dormant/variantOrder/1",
    ]);
  });

  it("detects same-length corrupted embedded artwork and missing fonts", () => {
    const before = fingerprint({ customImages: { art: { bytes: new Uint8Array([1, 2, 3]) } }, fonts: { poppins: { family: "Poppins" } } });
    const after = fingerprint({ customImages: { art: { bytes: new Uint8Array([1, 9, 3]) } } });
    expect(changedPaths(before, after)).toEqual(["/customImages/art/bytes/sha256", "/fonts"]);
  });
});
