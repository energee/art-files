import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetMaster, hintPath, hintTrusted, labelRelativeHint, masterIndex, newMasterId, rememberMaster, resolveMasterById, SHIPPED_MASTER_ID } from "../src/masters";
import { lolevMaster } from "./fixtures/lolevMaster";
import { starterMaster } from "../src/model/starterLayers";
import { parseMasterJson, serializeMaster } from "../src/model/files";

const stored = new Map<string, string>();
const fakeLocalStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  clear: () => stored.clear(),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() { return stored.size; },
};

beforeEach(() => {
  stored.clear();
  vi.resetModules();
  vi.stubGlobal("localStorage", fakeLocalStorage);
});
afterEach(() => vi.unstubAllGlobals());

// These imports must follow doMock: each case exercises a distinct platform/cache boundary.
describe("read-only master library previews", () => {
  it("does not register readable files or discard wrong-ID and missing rows", async () => {
    const master = { ...starterMaster(), id: "preview-correct", name: "Disk name" };
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async (path: string) => {
        if (path === "/gone.master") throw new Error("missing (os error 2)");
        return new TextEncoder().encode(JSON.stringify(master));
      },
    }));
    const cacheWrite = vi.fn();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: cacheWrite, cachedMaster: async () => null, dropCachedMaster: vi.fn(),
    }));
    try {
      const mod = await import("../src/masters");
      for (const id of ["preview-correct", "preview-wrong", "preview-gone"]) {
        stored.set(`labellab.master:${id}`, JSON.stringify({
          name: "Remembered name", path: id === "preview-gone" ? "/gone.master" : "/readable.master", lastSeen: "old",
        }));
      }
      stored.set("labellab.lastMaster", "preview-correct");
      const before = [...stored];
      expect(await mod.inspectLibraryMaster("preview-correct")).toMatchObject({
        resolved: { master, assets: {}, path: "/readable.master" }, source: "file",
      });
      expect(await mod.inspectLibraryMaster("preview-wrong")).toEqual({ resolved: null, source: "missing" });
      expect(await mod.inspectLibraryMaster("preview-gone")).toEqual({ resolved: null, source: "missing" });
      expect([...stored]).toEqual(before);
      expect(cacheWrite).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("@tauri-apps/api/core");
      vi.doUnmock("@/files");
      vi.doUnmock("@/masterCache");
    }
  });

  it("marks a cached preview as a remembered copy without binding a stale native path", async () => {
    const master = { ...starterMaster(), id: "preview-cache", name: "Cached name" };
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({ readNativeFile: async () => { throw new Error("missing (os error 2)"); } }));
    vi.doMock("@/masterCache", () => ({
      cachedMaster: async () => new TextEncoder().encode(JSON.stringify(master)),
    }));
    try {
      const mod = await import("../src/masters");
      stored.set("labellab.master:preview-cache", JSON.stringify({ name: "Cached", path: "/missing.master", lastSeen: "" }));
      expect(await mod.inspectLibraryMaster(master.id)).toEqual({ resolved: { master, assets: {} }, source: "cache" });
      expect(mod.masterIndex()[master.id].path).toBe("/missing.master");
    } finally {
      vi.doUnmock("@tauri-apps/api/core");
      vi.doUnmock("@/files");
      vi.doUnmock("@/masterCache");
    }
  });
});

describe("master library index", () => {
  it("resolves the shipped master with an empty index", async () => {
    expect(await resolveMasterById(SHIPPED_MASTER_ID)).toEqual({ master: starterMaster(), assets: {} });
  });
  it("remembers and lists a master", () => {
    rememberMaster(starterMaster(), "/tmp/starter.master");
    const idx = masterIndex();
    expect(idx[SHIPPED_MASTER_ID].path).toBe("/tmp/starter.master");
    expect(idx[SHIPPED_MASTER_ID].name).toBe("Starter");
  });
  it("unknown id with no hint resolves null", async () => {
    expect(await resolveMasterById("nope")).toBeNull();
  });
  it("rejects a barcode whose solidBackground is not a boolean", () => {
    const m = lolevMaster();
    const bc = m.layers.find((l) => l.kind === "barcode")!;
    (bc as unknown as { solidBackground: unknown }).solidBackground = "false";
    expect(() => parseMasterJson(JSON.parse(serializeMaster(m)))).toThrow(/solidBackground/);
  });
  it("survives a mangled index entry", () => {
    localStorage.setItem("labellab.masters", "{not json");
    expect(masterIndex()).toEqual({});
  });
  it("forgets a library master and leaves the next launch unpinned from it", async () => {
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    localStorage.setItem("labellab.lastMaster", SHIPPED_MASTER_ID);
    await forgetMaster(SHIPPED_MASTER_ID);
    expect(masterIndex()[SHIPPED_MASTER_ID]).toBeUndefined();
    expect(localStorage.getItem("labellab.lastMaster")).toBeNull();
  });

  // #407: a full localStorage (QuotaExceededError) must not reject — the
  // Save Master commit awaits this after the file is already written, and a
  // throw there left the saved master marked unsaved. Same guard as
  // retireIndexRow (which forgetMaster calls).
  it("rememberMaster resolves when localStorage.setItem throws", async () => {
    vi.stubGlobal("localStorage", {
      ...fakeLocalStorage,
      setItem: () => { throw new DOMException("full", "QuotaExceededError"); },
    });
    await expect(rememberMaster(starterMaster(), "/tmp/starter.master")).resolves.toBeUndefined();
  });
  // The index can outgrow the quota while the short last-master key still
  // fits: a failed index write must not skip pinning the applied master.
  it("rememberMaster still pins the last master when the index write throws", async () => {
    vi.stubGlobal("localStorage", {
      ...fakeLocalStorage,
      setItem: (k: string, v: string) => {
        if (k.startsWith("labellab.master:")) throw new DOMException("full", "QuotaExceededError");
        fakeLocalStorage.setItem(k, v);
      },
    });
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    expect(stored.get("labellab.lastMaster")).toBe(SHIPPED_MASTER_ID);
    expect(stored.has(`labellab.master:${SHIPPED_MASTER_ID}`)).toBe(false);
  });

  // #407 with a pre-#408 blob: the migration's own writes can hit the quota
  // too, and must not reject the save either.
  it("rememberMaster resolves when migrating a legacy blob hits the quota", async () => {
    stored.set("labellab.masters", JSON.stringify({ old: { name: "Old", path: "/tmp/old.master", lastSeen: "" } }));
    vi.stubGlobal("localStorage", {
      ...fakeLocalStorage,
      get length() { return stored.size; },
      setItem: (k: string, v: string) => {
        if (k.startsWith("labellab.master:")) throw new DOMException("full", "QuotaExceededError");
        fakeLocalStorage.setItem(k, v);
      },
    });
    await expect(rememberMaster(starterMaster(), "/tmp/starter.master")).resolves.toBeUndefined();
    expect(masterIndex().old).toMatchObject({ name: "Old" }); // the blob still lists
  });

  // #408: two windows share localStorage. When another window's save lands
  // between this window's read and write, whole-index read-modify-write
  // dropped the other window's row. The hook below runs window B's save
  // inside window A's first read and hands A the value it read before.
  it("a concurrent save from another window keeps both rows", async () => {
    const a = { ...starterMaster(), id: "master-a", name: "A" };
    const b = { ...starterMaster(), id: "master-b", name: "B" };
    let other: (() => void) | null = () => void rememberMaster(b, "/tmp/b.master");
    vi.stubGlobal("localStorage", {
      ...fakeLocalStorage,
      get length() { return stored.size; },
      getItem: (k: string) => {
        const v = stored.get(k) ?? null;
        const run = other;
        other = null;
        run?.();
        return v;
      },
    });
    await rememberMaster(a, "/tmp/a.master");
    expect(Object.keys(masterIndex()).sort()).toEqual(["master-a", "master-b"]);
  });

  // An index written before #408 (one JSON blob) still lists, and the next
  // write moves its rows to per-master keys without losing any.
  it("a pre-#408 index blob is read and migrated on the next write", async () => {
    stored.set("labellab.masters", JSON.stringify({
      old: { name: "Old", path: "/tmp/old.master", lastSeen: "2026-01-01T00:00:00.000Z" },
    }));
    expect(masterIndex().old).toMatchObject({ name: "Old", path: "/tmp/old.master" });
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    expect(stored.has("labellab.masters")).toBe(false);
    expect(Object.keys(masterIndex()).sort()).toEqual(["old", SHIPPED_MASTER_ID].sort());
    await forgetMaster("old");
    expect(masterIndex().old).toBeUndefined();
  });

  // Storage key order is the engine's (hash order in WebKit) and ids are
  // random, so the index sorts by name to keep the Master menu stable.
  it("lists rows in name order whatever order storage returns them", async () => {
    for (const [id, name] of [["master-1", "Cedar"], ["master-3", "Alder"], ["master-2", "Birch"]]) {
      await rememberMaster({ ...starterMaster(), id, name }, `/tmp/${id}.master`);
    }
    expect(Object.values(masterIndex()).map((e) => e.name)).toEqual(["Alder", "Birch", "Cedar"]);
  });
  it("keeps name order when an unmigrated blob sits beside per-master rows", () => {
    stored.set("labellab.master:master-a", JSON.stringify({ name: "B", path: "/a.master", lastSeen: "" }));
    stored.set("labellab.masters", JSON.stringify({ "master-z": { name: "A", path: "/z.master", lastSeen: "" } }));
    expect(Object.keys(masterIndex())).toEqual(["master-z", "master-a"]);
  });

  // Review of #465: a blob that parses to null (or holds non-object rows)
  // must not make every later save or Remove throw.
  it("a null legacy blob neither lists nor blocks a save", async () => {
    stored.set("labellab.masters", "null");
    expect(masterIndex()).toEqual({});
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    expect(masterIndex()[SHIPPED_MASTER_ID]?.path).toBe("/tmp/starter.master");
    expect(stored.has("labellab.masters")).toBe(false);
  });

  // #427: a stored row that is an object but lacks a string path (or name /
  // lastSeen) is skipped, not listed — hintTrusted's folderOf threw on it.
  it("skips stored rows whose fields are not strings", async () => {
    stored.set("labellab.master:no-path", JSON.stringify({ name: "NoPath", lastSeen: "" }));
    stored.set("labellab.master:num-name", JSON.stringify({ name: 5, path: "/n.master", lastSeen: "" }));
    stored.set("labellab.masters", JSON.stringify({
      legacy: { name: "L", path: null, lastSeen: "" },
      ok: { name: "Ok", path: "/ok/ok.master", lastSeen: "" },
    }));
    expect(Object.keys(masterIndex())).toEqual(["ok"]);
    expect(hintTrusted("/ok/x.master")).toBe(true);
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    expect(Object.keys(masterIndex()).sort()).toEqual(["ok", SHIPPED_MASTER_ID].sort());
  });

  // An id from an untrusted .master is a plain key, never the prototype.
  it("lists and forgets a master whose id is __proto__", async () => {
    await rememberMaster({ ...starterMaster(), id: "__proto__", name: "Odd" }, "/tmp/odd.master");
    expect(Object.keys(masterIndex())).toEqual(["__proto__"]);
    await forgetMaster("__proto__");
    expect(Object.keys(masterIndex())).toEqual([]);
  });

  // Window A starts migrating the blob; before A copies X, window B migrates
  // it and forgets X. A must not write X back.
  it("a migration racing another window's forget does not resurrect the row", async () => {
    stored.set("labellab.masters", JSON.stringify({
      x: { name: "X", path: "/tmp/x.master", lastSeen: "" },
    }));
    let other: (() => void) | null = () => void forgetMaster("x");
    vi.stubGlobal("localStorage", {
      ...fakeLocalStorage,
      get length() { return stored.size; },
      getItem: (k: string) => {
        const v = stored.get(k) ?? null;
        if (k === "labellab.masters" && v !== null) {
          const run = other;
          other = null;
          run?.();
        }
        return v;
      },
    });
    await rememberMaster(starterMaster(), "/tmp/starter.master");
    expect(masterIndex().x).toBeUndefined();
  });

  // Task 4's save/open round trip: a saved-then-reparsed master registers
  // under its own id, exactly as a freshly authored one would. This passes
  // unchanged because rememberMaster itself didn't change — the real work of
  // Task 4 is App.tsx's save/open wiring, which has no automated harness
  // (see task-4-report.md).
  it("a saved master registers in the library index under its own id", () => {
    const m = parseMasterJson(JSON.parse(serializeMaster(starterMaster())));
    rememberMaster(m, "/tmp/starter.master");
    expect(masterIndex()[m.id]).toMatchObject({ name: "Starter", path: "/tmp/starter.master" });
  });

  // Finding #6: a registered .master on disk whose id is the shipped id must
  // win over the built-in fixture — resolveMasterById must consult the
  // index/hint BEFORE falling back to starterMaster().
  it("a registered .master on disk for the shipped id wins over the built-in fixture", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const edited = starterMaster();
    edited.name = "ZZZ-EDITED";
    vi.doMock("@/files", () => ({
      readNativeFile: async () => new TextEncoder().encode(JSON.stringify(edited)),
    }));
    const mod = await import("../src/masters");
    mod.rememberMaster(edited, "/tmp/starter.master");
    const resolved = await mod.resolveMasterById(mod.SHIPPED_MASTER_ID);
    // Legacy JSON bytes resolve through unpackMaster's '{' sniff, asset-less.
    expect(resolved?.master.name).toBe("ZZZ-EDITED");
    expect(resolved?.assets).toEqual({});
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });

  // Desktop .master reads can fail (fs scope, a basename registered by the
  // hidden-input Open Master path) — the cached bytes from the last apply
  // must still win over the hardcoded fixture.
  it("cached bytes win when the desktop path cannot be read", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async () => { throw new Error("forbidden"); },
    }));
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, bytes: Uint8Array) => { held.set(id, bytes); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
    }));
    const { packMaster } = await import("../src/model/files");
    const mod = await import("../src/masters");
    const edited = { ...starterMaster(), name: "ZZZ-CACHED" };
    await mod.rememberMaster(edited, "starter.master", packMaster(edited, {}));
    expect((await mod.resolveMasterById(mod.SHIPPED_MASTER_ID))?.master.name).toBe("ZZZ-CACHED");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });

  it("an empty/broken index still yields the built-in fixture for the shipped id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async () => { throw new Error("not found"); },
    }));
    const mod = await import("../src/masters");
    const resolved = await mod.resolveMasterById(mod.SHIPPED_MASTER_ID);
    expect(resolved).toEqual({ master: starterMaster(), assets: {} });
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });

  // Minor (Wave B fix round): the file at the index's path parses fine, but
  // holds a DIFFERENT master's id than requested — a stale index entry
  // (moved/reused path) or a corrupt hint. readMasterAt's own `m.id === id`
  // check must reject it rather than handing back the wrong master.
  it("a file that parses but whose id doesn't match the requested id is rejected, not returned", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const wrongMaster = { ...starterMaster(), id: "master-someone-else" };
    vi.doMock("@/files", () => ({
      readNativeFile: async () => new TextEncoder().encode(JSON.stringify(wrongMaster)),
    }));
    const mod = await import("../src/masters");
    // Index entry claims to hold "master-requested", but the file at its
    // path is actually "master-someone-else".
    localStorage.setItem("labellab.masters", JSON.stringify({
      "master-requested": { name: "Stale", path: "/tmp/stale.master", lastSeen: new Date().toISOString() },
    }));
    expect(await mod.resolveMasterById("master-requested")).toBeNull();
    // The index row named a file that is a different master now.
    expect(mod.masterIndex()["master-requested"]).toBeUndefined();
    // Same mismatch via the hint path (no index entry at all).
    expect(await mod.resolveMasterById("master-requested", "/tmp/stale.master")).toBeNull();
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });

  // Save Master As over the same path mints a new id. Labels still name the
  // old one, and the browser cache still holds the old bytes. Opening the
  // label follows the file; a library lookup by the old id does not revive it.
  it("a label follows the master file when that file was saved under a new id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const onDisk = { ...starterMaster(), id: "master-newer", name: "Newer" };
    vi.doMock("@/files", () => ({
      readNativeFile: async () => new TextEncoder().encode(JSON.stringify(onDisk)),
    }));
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, bytes: Uint8Array) => { held.set(id, bytes); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async (id: string) => { held.delete(id); },
    }));
    const { packMaster } = await import("../src/model/files");
    const mod = await import("../src/masters");
    const old = { ...starterMaster(), id: "master-old", name: "Old" };
    await mod.rememberMaster(old, "/tmp/starter.master", packMaster(old, {}));
    localStorage.setItem("labellab.lastMaster", "master-old");
    expect(await mod.resolveMasterById("master-old")).toBeNull();
    expect(held.has("master-old")).toBe(false);
    expect(mod.masterIndex()["master-old"]).toBeUndefined();
    expect(localStorage.getItem("labellab.lastMaster")).toBe("master-newer");
    const followed = await mod.resolveLabelMaster("master-old", "/tmp/starter.master", "/tmp/beer.label");
    expect(followed?.master.id).toBe("master-newer");
    expect(followed?.master.name).toBe("Newer");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });

  // A restart reopens the last master. When its file was saved again under a
  // new id (Save Master As over the same path), the untitled tab follows the
  // file instead of falling back to the shipped master for that launch.
  it("an untitled restart follows the master file saved under a new id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const onDisk = { ...starterMaster(), id: "master-newer", name: "Newer" };
    vi.doMock("@/files", () => ({
      readNativeFile: async () => new TextEncoder().encode(JSON.stringify(onDisk)),
    }));
    const mod = await import("../src/masters");
    const old = { ...starterMaster(), id: "master-old", name: "Old" };
    await mod.rememberMaster(old, "/tmp/starter.master");
    const resolved = await mod.resolveDefaultMaster();
    expect(resolved.master.id).toBe("master-newer");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });

  // The index path now holds some other master and the label's hint can't be
  // read: the remembered copy of the label's own master still stands in, and
  // the stale index row is retired without taking those bytes with it.
  it("a label falls back to the remembered copy when its hint is unreadable and the index file is another master", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const other = { ...starterMaster(), id: "master-other", name: "Other" };
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => {
        if (p === "/tmp/indexed.master") return new TextEncoder().encode(JSON.stringify(other));
        throw new Error("forbidden");
      },
    }));
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, bytes: Uint8Array) => { held.set(id, bytes); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async (id: string) => { held.delete(id); },
    }));
    const { packMaster } = await import("../src/model/files");
    const mod = await import("../src/masters");
    const mine = { ...starterMaster(), id: "master-mine", name: "Mine" };
    await mod.rememberMaster(mine, "/tmp/indexed.master", packMaster(mine, {}));
    const r = await mod.resolveLabelMaster("master-mine", "/tmp/hint/mine.master", "/tmp/hint/beer.label");
    expect(r?.master.name).toBe("Mine");
    expect(mod.masterIndex()["master-mine"]).toBeUndefined();
    // The stand-in must outlive the open: the same label opens again.
    const again = await mod.resolveLabelMaster("master-mine", "/tmp/hint/mine.master", "/tmp/hint/beer.label");
    expect(again?.master.name).toBe("Mine");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });

  it("forgetting a master still drops its remembered bytes when storage refuses the write", async () => {
    const held = new Map<string, Uint8Array>([["m1", new Uint8Array([1])]]);
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async () => {},
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async (id: string) => { held.delete(id); },
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.masters", JSON.stringify({ m1: { name: "M", path: "/a.master", lastSeen: "" } }));
    vi.stubGlobal("localStorage", { ...fakeLocalStorage, setItem: () => { throw new Error("quota"); } });
    await expect(mod.forgetMaster("m1")).resolves.toBeUndefined();
    expect(held.has("m1")).toBe(false);
    vi.doUnmock("@/masterCache");
  });

  // #402: removing a master from the library is undoable — the index row,
  // the last-master key and the remembered bytes all come back as they were.
  it("undoing a library removal puts the row, the last master and the bytes back", async () => {
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, bytes: Uint8Array) => { held.set(id, bytes); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async (id: string) => { held.delete(id); },
    }));
    const mod = await import("../src/masters");
    const m = { ...starterMaster(), id: "m1", name: "M" };
    await mod.rememberMaster(m, "/a.master", new Uint8Array([7]));
    const before = mod.masterIndex().m1;
    const undo = await mod.removeFromLibrary("m1");
    expect(mod.masterIndex().m1).toBeUndefined();
    expect(held.has("m1")).toBe(false);
    expect(localStorage.getItem("labellab.lastMaster")).toBeNull();
    await undo();
    expect(mod.masterIndex().m1).toEqual(before);
    expect(held.get("m1")).toEqual(new Uint8Array([7]));
    expect(localStorage.getItem("labellab.lastMaster")).toBe("m1");
    vi.doUnmock("@/masterCache");
  });

  // The Undo note outlives other actions (File → Open Master does not touch
  // the picker), so a late Undo must not overwrite what happened since.
  it("a late undo leaves a re-added master and a newer last master alone", async () => {
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, bytes: Uint8Array) => { held.set(id, bytes); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async (id: string) => { held.delete(id); },
    }));
    const mod = await import("../src/masters");
    const m = { ...starterMaster(), id: "m1", name: "M" };
    await mod.rememberMaster(m, "/a.master", new Uint8Array([7]));
    const undo = await mod.removeFromLibrary("m1");
    await mod.rememberMaster({ ...m, name: "M2" }, "/b.master", new Uint8Array([8]));
    await undo();
    expect(mod.masterIndex().m1.path).toBe("/b.master");
    expect(held.get("m1")).toEqual(new Uint8Array([8]));

    const undo2 = await mod.removeFromLibrary("m1");
    await mod.rememberMaster({ ...m, id: "m2", name: "Other" }, "/c.master");
    await undo2();
    expect(mod.masterIndex().m1.path).toBe("/b.master");
    expect(localStorage.getItem("labellab.lastMaster")).toBe("m2");
    vi.doUnmock("@/masterCache");
  });

  // A re-add can land while Undo awaits the byte write; the newer row stays.
  it("an undo yields to a master re-added while it writes the bytes back", async () => {
    let onPut: () => void = () => {};
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async () => { onPut(); },
      cachedMaster: async () => new Uint8Array([7]),
      dropCachedMaster: async () => {},
    }));
    const mod = await import("../src/masters");
    const m = { ...starterMaster(), id: "m1", name: "M" };
    await mod.rememberMaster(m, "/a.master");
    const undo = await mod.removeFromLibrary("m1");
    onPut = () => {
      onPut = () => {};
      void mod.rememberMaster(m, "/b.master");
    };
    await undo();
    expect(mod.masterIndex().m1.path).toBe("/b.master");
    vi.doUnmock("@/masterCache");
  });

  // The index lists by name, so a restored row lands back in its place.
  it("an undo puts the master back where it was in the library", async () => {
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async () => {}, cachedMaster: async () => null, dropCachedMaster: async () => {},
    }));
    const mod = await import("../src/masters");
    for (const id of ["a", "b", "c"]) await mod.rememberMaster({ ...starterMaster(), id, name: id }, `/${id}.master`);
    const undo = await mod.removeFromLibrary("a");
    await undo();
    expect(Object.keys(mod.masterIndex())).toEqual(["a", "b", "c"]);
    vi.doUnmock("@/masterCache");
  });

  // A .label is shared, so its masterHint is untrusted: only a path beside
  // the label or beside an already-registered master may be read.
  it("reads a hint only when it sits beside the label or a registered master", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const reads: string[] = [];
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => { reads.push(p); throw new Error("not found"); },
    }));
    const mod = await import("../src/masters");
    const label = "/Users/me/beers/a.label";
    await mod.resolveMasterById("x", "/Users/me/beers/../../../etc/x.master", label);
    await mod.resolveMasterById("x", "/elsewhere/x.master", label);
    await mod.resolveMasterById("x", "/elsewhere/x.master"); // no label path, empty index
    expect(reads).toEqual([]);
    await mod.resolveMasterById("x", "/Users/me/beers/masters/x.master", label);
    localStorage.setItem("labellab.masters", JSON.stringify({
      other: { name: "Other", path: "/lib/other.master", lastSeen: "" },
    }));
    await mod.resolveMasterById("x", "/lib/x.master");
    expect(reads).toEqual(["/Users/me/beers/masters/x.master", "/lib/x.master"]);
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // Two files can carry one master id: the same shipped master edited and
  // saved on two machines, or two legacy 8-hex forks that collided (#405).
  // The index holds one path per id, so a label must open the file at its own
  // trusted hint before the index's file for that id.
  it("a label opens the master at its own hint path when another file holds the same id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const theirs = { ...starterMaster(), id: "master-dup", name: "Theirs" };
    const ours = { ...starterMaster(), id: "master-dup", name: "Ours" };
    const reads: string[] = [];
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => {
        reads.push(p);
        return new TextEncoder().encode(JSON.stringify(p === "/beers/ours.master" ? ours : theirs));
      },
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.masters", JSON.stringify({
      "master-dup": { name: "Theirs", path: "/lib/theirs.master", lastSeen: "" },
    }));
    const r = await mod.resolveLabelMaster("master-dup", "/beers/ours.master", "/beers/beer.label");
    expect(r?.master.name).toBe("Ours");
    // The tab binds Save Master and its saved masterHint to this path.
    expect(r?.path).toBe("/beers/ours.master");
    expect(reads[0]).toBe("/beers/ours.master");
    // The library keeps its own file for the id: a shared label does not
    // take over the entry, so a library pick and other tabs still get it.
    expect(mod.masterIndex()["master-dup"]?.path).toBe("/lib/theirs.master");
    expect((await mod.resolveMasterById("master-dup"))?.master.name).toBe("Theirs");
    // A second label with the same id opens its own file without moving the row.
    const t = await mod.resolveLabelMaster("master-dup", "/lib/theirs.master", "/lib/b.label");
    expect(t?.master.name).toBe("Theirs");
    expect(mod.masterIndex()["master-dup"]?.path).toBe("/lib/theirs.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // A label received from someone else, for a master this library has never
  // seen: the file beside it joins the library so later opens find it.
  it("a hinted master joins the library when the library has no file for its id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const theirs = { ...starterMaster(), id: "master-new", name: "New" };
    vi.doMock("@/files", () => ({
      readNativeFile: async () => new TextEncoder().encode(JSON.stringify(theirs)),
    }));
    const mod = await import("../src/masters");
    const r = await mod.resolveLabelMaster("master-new", "/beers/new.master", "/beers/beer.label");
    expect(r?.master.name).toBe("New");
    expect(mod.masterIndex()["master-new"]?.path).toBe("/beers/new.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // "Use current" in the missing-master dialog re-resolves the tab's master
  // through the tab's own file, passed as its own trust root: the library's
  // row for the id may name a different file (#405).
  it("a file passed as its own trust root resolves over the library row for its id", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const theirs = { ...starterMaster(), id: "master-dup", name: "Theirs" };
    const ours = { ...starterMaster(), id: "master-dup", name: "Ours" };
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) =>
        new TextEncoder().encode(JSON.stringify(p === "/elsewhere/ours.master" ? ours : theirs)),
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.masters", JSON.stringify({
      "master-dup": { name: "Theirs", path: "/lib/theirs.master", lastSeen: "" },
    }));
    const own = "/elsewhere/ours.master";
    const r = await mod.resolveMasterById("master-dup", own, own);
    expect(r?.master.name).toBe("Ours");
    expect(r?.path).toBe(own);
    expect(mod.masterIndex()["master-dup"]?.path).toBe("/lib/theirs.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // The library's file for the id was moved or deleted: the label's hint
  // repairs the row instead of leaving it pointing at nothing.
  it("a hinted master replaces a library row whose file is gone", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const moved = { ...starterMaster(), id: "master-moved", name: "Moved" };
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => {
        if (p !== "/beers/moved.master") throw new Error("not found");
        return new TextEncoder().encode(JSON.stringify(moved));
      },
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.masters", JSON.stringify({
      "master-moved": { name: "Moved", path: "/lib/old.master", lastSeen: "" },
    }));
    const r = await mod.resolveLabelMaster("master-moved", "/beers/moved.master", "/beers/beer.label");
    expect(r?.master.name).toBe("Moved");
    expect(mod.masterIndex()["master-moved"]?.path).toBe("/beers/moved.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // Save Master As used to mint 8 hex chars, few enough to collide (#405).
  it("mints a full UUID for a forked master", () => {
    const a = newMasterId();
    expect(a).toMatch(/^master-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(newMasterId()).not.toBe(a);
  });
  it("hintTrusted is lexical and separator-agnostic", () => {
    expect(hintTrusted("/a/b/x.master", "/a/b/l.label")).toBe(true);
    expect(hintTrusted("C:\\labels\\x.master", "C:/labels/l.label")).toBe(true);
    expect(hintTrusted("/a/bc/x.master", "/a/b/l.label")).toBe(false);
    expect(hintTrusted("/a/b/../c/x.master", "/a/b/l.label")).toBe(false);
    expect(hintTrusted("x.master", "l.label")).toBe(false); // a bare name has no folder
    expect(hintTrusted("/a/b/x.master")).toBe(false);
  });
  // #428: a saved label names its master relative to itself, so a shared
  // .label no longer carries this machine's absolute path (and username).
  it("labelRelativeHint writes the master's path relative to the label", () => {
    expect(labelRelativeHint("/Users/me/beers/x.master", "/Users/me/beers/a.label")).toBe("./x.master");
    expect(labelRelativeHint("/Users/me/beers/m/x.master", "/Users/me/beers/a.label")).toBe("./m/x.master");
    expect(labelRelativeHint("/Users/me/lib/x.master", "/Users/me/beers/a.label")).toBe("../lib/x.master");
    expect(labelRelativeHint("C:\\x\\lib\\x.master", "C:\\x\\beers\\a.label")).toBe("../lib/x.master");
    expect(labelRelativeHint("C:\\x\\lib\\x.master", "c:\\x\\beers\\a.label")).toBe("../lib/x.master");
    // No relative path between drives: no hint rather than an absolute one.
    expect(labelRelativeHint("D:\\lib\\x.master", "C:\\beers\\a.label")).toBeUndefined();
    // Sharing only the root, a relative path would climb to it and spell out
    // the master's absolute folders (username included): no hint either.
    expect(labelRelativeHint("/Users/ted/m/x.master", "/Volumes/Share/a.label")).toBeUndefined();
    expect(labelRelativeHint("C:\\Users\\ted\\x.master", "C:\\Shared\\a.label")).toBeUndefined();
    // A browser basename has nothing local in it; a recovery snapshot (no
    // label path) never leaves this machine.
    expect(labelRelativeHint("x.master", "a.label")).toBe("x.master");
    expect(labelRelativeHint("/Users/me/lib/x.master")).toBe("/Users/me/lib/x.master");
    expect(labelRelativeHint(undefined, "/a/b.label")).toBeUndefined();
  });
  it("hintPath resolves a label-relative hint against the label's folder", () => {
    expect(hintPath("./x.master", "/Users/me/beers/a.label")).toBe("/Users/me/beers/x.master");
    // A bare name is a browser file name, not a file beside this label.
    expect(hintPath("x.master", "/Users/me/beers/a.label")).toBe("x.master");
    expect(hintPath("../lib/x.master", "/Users/me/beers/a.label")).toBe("/Users/me/lib/x.master");
    expect(hintPath("../lib/x.master", "C:\\beers\\a.label")).toBe("C:\\lib\\x.master");
    // An absolute hint from an older version is used as written.
    expect(hintPath("/Users/me/lib/x.master", "/Users/me/beers/a.label")).toBe("/Users/me/lib/x.master");
    // Climbing past the root, or no label path to resolve against: unchanged
    // (and so untrusted by hintTrusted).
    expect(hintPath("../../../x.master", "/beers/a.label")).toBe("../../../x.master");
    expect(hintPath("x.master")).toBe("x.master");
  });
  it("a label-relative hint is read beside the label or a library master, never above them", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const reads: string[] = [];
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => { reads.push(p); throw new Error("not found"); },
    }));
    const mod = await import("../src/masters");
    const label = "/Users/me/beers/a.label";
    await mod.resolveLabelMaster("x", "../../../etc/x.master", label);
    await mod.resolveLabelMaster("x", "../elsewhere/x.master", label);
    expect(reads).toEqual([]);
    await mod.resolveLabelMaster("x", "masters/x.master", label);
    localStorage.setItem("labellab.master:other", JSON.stringify({ name: "Other", path: "/Users/me/lib/other.master", lastSeen: "" }));
    await mod.resolveLabelMaster("x", "../lib/x.master", label);
    expect(reads).toEqual(["/Users/me/beers/masters/x.master", "/Users/me/lib/x.master"]);
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  it("a label-relative hint opens its master and binds the tab to the full path", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    const ours = { ...starterMaster(), id: "master-rel", name: "Ours" };
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => {
        if (p !== "/beers/ours.master") throw new Error("not found");
        return new TextEncoder().encode(JSON.stringify(ours));
      },
    }));
    const mod = await import("../src/masters");
    const r = await mod.resolveLabelMaster("master-rel", "./ours.master", "/beers/beer.label");
    expect(r?.master.name).toBe("Ours");
    expect(r?.path).toBe("/beers/ours.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
  });
  // #428: a row whose file the OS reports gone, with no remembered copy to
  // stand in, would list a master that can never open — drop it. A refused
  // read (scope) is not "gone", so that row stays.
  it("drops a library row whose file is gone and has no remembered copy", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => {
        throw new Error(p.includes("gone")
          ? `failed to open file at path: ${p} with error: No such file or directory (os error 2)`
          : `forbidden path: ${p}`);
      },
    }));
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async () => {}, cachedMaster: async () => null, dropCachedMaster: async () => {},
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.master:master-gone", JSON.stringify({ name: "Gone", path: "/lib/gone.master", lastSeen: "" }));
    localStorage.setItem("labellab.master:master-locked", JSON.stringify({ name: "Locked", path: "/lib/locked.master", lastSeen: "" }));
    expect(await mod.resolveMasterById("master-gone")).toBeNull();
    expect(await mod.resolveMasterById("master-locked")).toBeNull();
    expect(mod.masterIndex()["master-gone"]).toBeUndefined();
    expect(mod.masterIndex()["master-locked"]?.path).toBe("/lib/locked.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });
  // A label open, or the launch-time default master, reports nothing to the
  // operator: a share or volume that isn't mounted yet reads as "gone" too,
  // so only a library pick (which says it could not open) drops the row.
  it("keeps a gone row on a label open or the launch-time default", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => { throw new Error(`failed to open file at path: ${p} with error: (os error 2)`); },
    }));
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async () => {}, cachedMaster: async () => null, dropCachedMaster: async () => {},
    }));
    const mod = await import("../src/masters");
    localStorage.setItem("labellab.master:master-share", JSON.stringify({ name: "Share", path: "/Volumes/Share/s.master", lastSeen: "" }));
    localStorage.setItem("labellab.lastMaster", "master-share");
    expect(await mod.resolveLabelMaster("master-share")).toBeNull();
    await mod.resolveDefaultMaster();
    expect(mod.masterIndex()["master-share"]?.path).toBe("/Volumes/Share/s.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });
  it("keeps a row whose file is gone while a remembered copy stands in", async () => {
    vi.doMock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
    vi.doMock("@/files", () => ({
      readNativeFile: async (p: string) => { throw new Error(`failed to open file at path: ${p} with error: (os error 2)`); },
    }));
    const held = new Map<string, Uint8Array>();
    vi.doMock("@/masterCache", () => ({
      cacheMaster: async (id: string, b: Uint8Array) => { held.set(id, b); },
      cachedMaster: async (id: string) => held.get(id) ?? null,
      dropCachedMaster: async () => {},
    }));
    const { packMaster } = await import("../src/model/files");
    const mod = await import("../src/masters");
    const m = { ...starterMaster(), id: "master-held", name: "Held" };
    await mod.rememberMaster(m, "/lib/held.master", packMaster(m, {}));
    expect((await mod.resolveMasterById("master-held"))?.master.name).toBe("Held");
    expect(mod.masterIndex()["master-held"]?.path).toBe("/lib/held.master");
    vi.doUnmock("@tauri-apps/api/core");
    vi.doUnmock("@/files");
    vi.doUnmock("@/masterCache");
  });
});
