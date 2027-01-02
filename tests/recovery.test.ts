// recovery.test.ts — only snapshots from a launch that is no longer running
// are offered back (#394), and snapshot writes land in call order.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fileVersion } from "@/fileVersions";
import { packLabel, unpackLabel } from "@/model/files";
import type { LabelFile } from "@/model/layers";
import { notify } from "@/notify";
import { deferred } from "./deferred";

vi.mock("@/notify", () => ({ notify: { error: vi.fn() } }));

const store = new Map<string, unknown>();
/** Every key a put landed on, in order: what a snapshot actually rewrites. */
const puts: string[] = [];
/** The next write fails, as a full quota does. */
let refuseNext = false;
/** Hold a snapshot transaction at the storage boundary, only when requested. */
let heldPut: { started: () => void; release: Promise<void> } | null = null;
vi.mock("@/masterCache", () => ({
  RECOVERY_STORE: "recovery",
  // A minimal object store: put/delete/getAllKeys/get against the map.
  run: async (mode: string, act: (s: unknown) => { result: unknown }) => {
    if (mode === "readwrite" && refuseNext) { refuseNext = false; return null; }
    const landing: Promise<void>[] = [];
    const result = act({
      put: (v: unknown, k: string) => {
        const held = heldPut;
        heldPut = null;
        landing.push((async () => {
          if (held) { held.started(); await held.release; }
          store.set(k, v);
          puts.push(k);
        })());
        return { result: k };
      },
      delete: (k: string) => ({ result: (store.delete(k), undefined) }),
      getAllKeys: () => ({ result: [...store.keys()] }),
      get: (k: string) => ({ result: store.get(k) }),
    }).result ?? null;
    await Promise.all(landing);
    return result;
  },
}));

const { LAUNCH_ID, canRebind, dropRecovery, earlierSnapshots, fromEarlierLaunch, keepRecovery, recoveryKey } =
  await import("@/recovery");

it("keys a tab's snapshot under this launch", () => {
  expect(recoveryKey(3)).toBe(`${LAUNCH_ID}:3`);
});

it("offers only keys from a launch that is not live", () => {
  expect(fromEarlierLaunch(["now:1", "old:1", "old:2", "nowish:1", "other:4"], ["now", "other"]))
    .toEqual(["old:1", "old:2", "nowish:1"]);
});

it("never offers this launch's own snapshots", async () => {
  store.clear();
  const snap = { name: "a.label", bytes: new Uint8Array([1]), savedAt: 2 };
  await keepRecovery(recoveryKey(1), snap);
  store.set("crashed:1", { ...snap, savedAt: 1 });
  expect((await earlierSnapshots()).map((r) => r.key)).toEqual(["crashed:1"]);
});

it("a drop issued after a snapshot is never overtaken by it", async () => {
  store.clear();
  const started = deferred<void>();
  const release = deferred<void>();
  heldPut = { started: started.resolve, release: release.promise };
  onTestFinished(() => { release.resolve(); heldPut = null; });
  const kept = keepRecovery("k", { name: "a.label", bytes: new Uint8Array([1]), savedAt: 1 });
  await started.promise;
  const dropped = dropRecovery("k"); // a save finishing while the snapshot is still writing
  expect(store.has("k")).toBe(false);
  release.resolve();
  await Promise.all([kept, dropped]);
  expect(store.has("k")).toBe(false);
});

// #717: a snapshot's art rides in a record of its own, so a pause after typing
// neither re-zips nor rewrites it.
describe("a snapshot's art", () => {
  const label = (name: string): LabelFile => ({ formatVersion: 3, masterId: "m", enabledVariants: [], values: { name } });
  const texture = { name: "art.png", bytes: new Uint8Array([1, 2, 3]) };
  const baseline = { digest: "a".repeat(64), modifiedAt: 900 };
  const snap = (name: string) => ({
    name: "a.label", bytes: packLabel(label(name), {}), savedAt: 1,
    filePath: "/w/a.label", fileModifiedAt: 900, fileVersion: baseline,
  });
  const packer = (ids: readonly unknown[]) => ({ ids, pack: vi.fn(() => packLabel(label("older"), { texture })) });
  const crash = (from: string, to: string) => {
    for (const [k, v] of [...store]) if (k.startsWith(from)) { store.delete(k); store.set(to + k.slice(from.length), v); }
  };

  it("is packed and written once while it stays the same", async () => {
    store.clear();
    puts.length = 0;
    const key = recoveryKey(10);
    const ids = [{}, null, {}];
    const art = packer(ids);
    for (const name of ["a", "b", "c"]) await keepRecovery(key, snap(name), { ...art, ids: [...ids] });
    expect(art.pack).toHaveBeenCalledTimes(1);
    expect(puts.filter((k) => k !== key)).toHaveLength(1);
    expect(puts.filter((k) => k === key)).toHaveLength(3);
  });

  it("withholds a snapshot whose art record never landed", async () => {
    store.clear();
    const key = recoveryKey(19);
    await keepRecovery(key, snap("a"), packer([{}]));
    crash(key, "crashed:19");
    store.delete("crashed:19:art");
    expect(await earlierSnapshots()).toEqual([]);
  });

  it.each(["label", "art"])("a damaged %s record cannot hide other recoverable documents or delete their artwork", async (damaged) => {
    store.clear();
    vi.mocked(notify.error).mockClear();
    const older = packLabel(label("Older"), { texture });
    const latest = snap("Latest");
    store.set("crashed:older", { name: "older.label", bytes: older, savedAt: 1 });
    store.set("crashed:broken", {
      ...snap("Broken"), name: "broken.label", savedAt: 2, splitArt: true,
      ...(damaged === "label" && { bytes: new Uint8Array([1]) }),
    });
    store.set("crashed:broken:art", damaged === "art" ? new Uint8Array([1]) : older);
    store.set("crashed:latest", { ...latest, savedAt: 3, splitArt: true });
    store.set("crashed:latest:art", older);

    const recovered = await earlierSnapshots();
    expect(recovered.map(({ key }) => key)).toEqual(["crashed:older", "crashed:latest"]);
    expect(recovered.map(({ bytes }) => unpackLabel(bytes).label?.values.name)).toEqual(["Older", "Latest"]);
    for (const { bytes } of recovered) expect(unpackLabel(bytes).assets.texture).toEqual(texture);
    expect(notify.error).toHaveBeenCalledWith("Could not restore broken.label. Its recovery copy has been kept.",
      expect.objectContaining({ id: "recovery:crashed:broken", description: expect.any(String) }));
    expect(store.has("crashed:broken")).toBe(true);
    expect(store.has("crashed:broken:art")).toBe(true);
  });

  it("is packed again when any of it changes, or once its snapshot was dropped", async () => {
    store.clear();
    const key = recoveryKey(11);
    const art = packer([{}]);
    await keepRecovery(key, snap("a"), art);
    await dropRecovery(key);
    expect(store.size).toBe(0);
    await keepRecovery(key, snap("a"), art);
    expect(art.pack).toHaveBeenCalledTimes(2);
    await keepRecovery(key, snap("a"), { ...art, ids: [{}] });
    expect(art.pack).toHaveBeenCalledTimes(3);
  });

  it("a failed art pack leaves the last recoverable label and art untouched", async () => {
    store.clear();
    const key = recoveryKey(12);
    await keepRecovery(key, snap("last good"), packer([{}]));
    puts.length = 0;
    expect(await keepRecovery(key, snap("unsaved replacement"), {
      ids: [{}], pack: () => { throw new Error("could not pack art"); },
    })).toBe(false);
    expect(puts).toEqual([]);
    crash(key, "crashed:12");
    const [restored] = await earlierSnapshots();
    expect(restored.key).toBe("crashed:12");
    const { label: recovered, assets } = unpackLabel(restored.bytes);
    expect(recovered?.values.name).toBe("last good");
    expect(assets.texture).toEqual(texture);
  });

  it("is written again after a write that failed", async () => {
    store.clear();
    const key = recoveryKey(13);
    const art = packer([{}]);
    refuseNext = true;
    expect(await keepRecovery(key, snap("a"), art)).toBe(false);
    await keepRecovery(key, snap("b"), art);
    expect(art.pack).toHaveBeenCalledTimes(2);
  });

  it("restores the newest label with its own art when the preceding queued write failed", async () => {
    const key = recoveryKey(20);
    await keepRecovery(key, snap("original"), packer([{}]));
    const replacement = { name: "replacement.png", bytes: new Uint8Array([4, 5]) };
    const art = { ids: [{}], pack: () => packLabel(label("replacement"), { texture: replacement }) };
    refuseNext = true;
    const first = keepRecovery(key, snap("first edit"), art);
    const second = keepRecovery(key, snap("second edit"), art);
    expect(await Promise.all([first, second])).toEqual([false, true]);

    crash(key, "crashed:20");
    const restored = (await earlierSnapshots()).find((r) => r.key === "crashed:20")!;
    const { label: latest, assets } = unpackLabel(restored.bytes);
    expect(restored.fileVersion).toEqual(baseline);
    expect(latest?.values.name).toBe("second edit");
    expect(assets.texture).toEqual(replacement);
  });

  it("comes back joined to the newest label, offered as one snapshot", async () => {
    store.clear();
    const key = recoveryKey(14);
    await keepRecovery(key, snap("older"), packer([{}]));
    await keepRecovery(key, snap("newest"), packer([]));
    crash(key.slice(0, key.indexOf(":")), "crashed");
    const offered = await earlierSnapshots();
    expect(offered.map((r) => r.key)).toEqual(["crashed:14"]);
    const { label: restored, assets } = unpackLabel(offered[0].bytes);
    expect(offered[0].fileVersion).toEqual(baseline);
    expect(restored?.values.name).toBe("newest");
    expect(assets.texture?.name).toBe("art.png");
    expect([...assets.texture!.bytes]).toEqual([1, 2, 3]);
    await dropRecovery("crashed:14");
    expect(store.size).toBe(0);
  });

  // What every released build through 0.1.118 wrote: one record holding a whole
  // .label. An update must still open what the old build left behind.
  it("in a released build's snapshot stays in its bytes, untouched", async () => {
    store.clear();
    const bytes = packLabel(label("released"), { texture });
    store.set("crashed:1", { name: "a.label", bytes, savedAt: 5, filePath: "/w/a.label", fileModifiedAt: 4 });
    const [r] = await earlierSnapshots();
    expect(r).toEqual({ key: "crashed:1", name: "a.label", bytes, savedAt: 5, filePath: "/w/a.label", fileModifiedAt: 4 });
  });
});

// The saved file, not the edited recovery archive, is the reconnect baseline.
const saved = await fileVersion(new Uint8Array([1]), 900);
describe("canRebind", () => {
  const snap = {
    name: "a.label", bytes: new Uint8Array([2]), savedAt: 1000,
    filePath: "/w/a.label", fileModifiedAt: 900, fileVersion: saved,
  };
  it("rebinds exactly matching saved content and mtime, even though the snapshot is edited", () => {
    expect(canRebind(snap, { ...saved }, [])).toBe(true);
  });
  it("never rebinds a snapshot that has no path", () => {
    expect(canRebind({ ...snap, filePath: undefined }, saved, [])).toBe(false);
  });
  it("restores legacy mtime-only snapshots without authorizing a reconnect", () => {
    expect(canRebind({ ...snap, fileVersion: undefined }, saved, [])).toBe(false);
  });
  it("never rebinds when either content digest is missing or empty", () => {
    for (const digest of [undefined, ""]) {
      const unknown = { ...saved, digest } as typeof saved;
      expect(canRebind({ ...snap, fileVersion: unknown }, saved, [])).toBe(false);
      expect(canRebind(snap, unknown, [])).toBe(false);
    }
  });
  it("never rebinds a missing file or an unknown check", () => {
    expect(canRebind(snap, null, [])).toBe(false);
    expect(canRebind(snap, undefined, [])).toBe(false);
  });
  it("never rebinds when either mtime is unknown", () => {
    expect(canRebind({ ...snap, fileVersion: { ...saved, modifiedAt: null } }, saved, [])).toBe(false);
    expect(canRebind(snap, { ...saved, modifiedAt: null }, [])).toBe(false);
    expect(canRebind({ ...snap, fileVersion: { ...saved, modifiedAt: null } }, { ...saved, modifiedAt: null }, [])).toBe(false);
  });
  it("never rebinds a same-time replacement with different content", async () => {
    const replacement = await fileVersion(snap.bytes, 900);
    expect(canRebind(snap, replacement, [])).toBe(false);
  });
  it("never rebinds identical content written again, including before the snapshot", () => {
    for (const modifiedAt of [950, 1001])
      expect(canRebind(snap, { ...saved, modifiedAt }, [])).toBe(false);
  });
  it("never rebinds a file another tab already holds", () => {
    expect(canRebind(snap, saved, ["/w/a.label"])).toBe(false);
  });
});
