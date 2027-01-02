// @vitest-environment happy-dom
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bytesPart } from "../src/filePickers";
import { clearMasterHistory, keepRevision, masterHistory, readPreviousMaster, readRevision, recordReplacedMaster } from "../src/masterHistory";
import { readHistoryTarget, restoreLibraryRevision } from "../src/masterLibraryFiles";
import { masterIndex } from "../src/masters";
import { packMaster, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";

const master = { ...starterMaster(), id: "brewery" };
const archive = (name: string, id = master.id) => packMaster({ ...master, name, id }, {});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function file(initial: Uint8Array) {
  let bytes = initial;
  let staged = bytes;
  const handle = {
    name: "brand.master",
    getFile: vi.fn(async () => new File([bytesPart(bytes)], "brand.master", { lastModified: 1 })),
    createWritable: vi.fn(async () => ({
      write: async (next: Uint8Array) => { staged = next; }, close: async () => { bytes = staged; },
    })),
  };
  return { handle, target: { handle: handle as unknown as FileSystemFileHandle }, read: () => bytes,
    change: (next: Uint8Array) => { bytes = next; } };
}

it("restores original archive bytes, keeps a rollback copy and does not switch the last applied master", async () => {
  const old = archive("Original");
  const disk = file(old);
  const original = await readPreviousMaster(disk.target);
  const newer = archive("Seasonal");
  disk.change(newer);
  await recordReplacedMaster(original, newer);
  const [entry] = await masterHistory(master.id);
  const review = await readHistoryTarget(master.id, disk.target);
  const restored = await restoreLibraryRevision(review!, entry);
  expect(restored.master.name).toBe("Original");
  expect(disk.read()).toEqual(old);
  expect(masterIndex()[master.id].name).toBe("Original");
  expect(localStorage.getItem("labellab.lastMaster")).toBeNull();
  const [rollback] = await masterHistory(master.id);
  expect((await readRevision(rollback)).bytes).toEqual(newer);
  await restoreLibraryRevision((await readHistoryTarget(master.id, disk.target))!, rollback);
  expect(disk.read()).toEqual(newer);
});

it("refuses to overwrite another ID or a same-ID edit that arrived while saving the rollback copy", async () => {
  const disk = file(archive("Current"));
  const review = (await readHistoryTarget(master.id, disk.target))!;
  await keepRevision(master, archive("Old"));
  const [entry] = await masterHistory(master.id);
  await expect(restoreLibraryRevision(review, { ...entry, id: "other" })).rejects.toThrow("different master");
  const other = archive("Other tab");
  disk.handle.getFile.mockImplementationOnce(async () => {
    const viewed = new File([bytesPart(disk.read())], disk.handle.name);
    disk.change(other);
    return viewed;
  });
  await expect(restoreLibraryRevision(review, entry)).rejects.toThrow("Review it again");
  expect(disk.read()).toEqual(other);
  expect(disk.handle.createWritable).not.toHaveBeenCalled();
  expect(masterIndex()).toEqual({});
});

it("protects the file and existing history when the rollback transaction fails", async () => {
  const disk = file(archive("Current"));
  const review = (await readHistoryTarget(master.id, disk.target))!;
  await keepRevision(master, archive("Older"));
  const [entry] = await masterHistory(master.id);
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(function (this: IDBObjectStore, value, key) {
    const result = put.call(this, value, key);
    this.transaction.abort();
    return result;
  });
  await expect(restoreLibraryRevision(review, entry)).rejects.toThrow("Local master history");
  expect(disk.handle.createWritable).not.toHaveBeenCalled();
  expect(unpackMaster(disk.read()).master.name).toBe("Current");
  expect(await masterHistory(master.id)).toEqual([entry]);
});

it("keeps concurrent revisions distinct and only clears this master's history, never the live file", async () => {
  const disk = file(archive("Current"));
  const other = { ...master, id: "another" };
  await Promise.all([keepRevision(master, archive("Earlier")), keepRevision(master, archive("Later")),
    keepRevision(other, archive("Keep", other.id))]);
  const history = await masterHistory(master.id);
  expect((await Promise.all(history.map(readRevision))).map((row) => row.master.name).sort()).toEqual(["Earlier", "Later"]);
  await clearMasterHistory(master.id);
  expect(await masterHistory(master.id)).toEqual([]);
  const [remaining] = await masterHistory(other.id);
  expect((await readRevision(remaining)).master.name).toBe("Keep");
  const review = (await readHistoryTarget(master.id, disk.target))!;
  await expect(restoreLibraryRevision(review, history[0])).rejects.toThrow("no longer available");
  expect(disk.handle.createWritable).not.toHaveBeenCalled();
});

it("prunes oldest saves by master, then globally, without retaining orphaned archives", async () => {
  const versions = Array.from({ length: 11 }, (_, i) => ({ ...master, name: `Edition ${i}` }));
  await keepRevision(master, archive("First"));
  const [old] = await masterHistory(master.id);
  for (const version of versions) await keepRevision(version, archive(version.name));
  expect((await masterHistory(master.id)).map((row) => row.name)).toEqual(versions.slice(1).reverse().map((v) => v.name));
  await expect(readRevision(old)).rejects.toThrow("no longer available");
  for (let i = 0; i < 55; i++) {
    const next = { ...master, id: `other-${i}` };
    await keepRevision(next, archive(next.id, next.id));
  }
  const kept = await masterHistory(master.id);
  expect(kept.map((row) => row.name)).toEqual(versions.slice(2).reverse().map((v) => v.name));
  expect((await readRevision(kept[0])).master.name).toBe("Edition 10");
});
