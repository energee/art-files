// printer-profiles.test.ts — the IndexedDB profile store (src/printerProfiles.ts).
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deletePrinterProfile, readPrinterProfile, savePrinterProfile } from "../src/printerProfiles";

beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps replacements independent, and removing one cannot remove another", async () => {
  const first = await savePrinterProfile({ name: "Press.icc", bytes: new Uint8Array([1, 2, 3]) });
  const second = await savePrinterProfile({ name: "Press.icc", bytes: new Uint8Array([4, 5, 6]) });
  expect(first.id).not.toBe(second.id);
  await deletePrinterProfile(first);
  await expect(readPrinterProfile(first)).rejects.toThrow("Please choose the file again");
  expect(await readPrinterProfile(second)).toEqual({ name: "Press.icc", bytes: new Uint8Array([4, 5, 6]) });
});

it("does not let a caller mutate a stored profile's bytes", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const selection = await savePrinterProfile({ name: "Press.icm", bytes });
  bytes[0] = 99;
  const read = await readPrinterProfile(selection);
  read.bytes[1] = 99;
  expect((await readPrinterProfile(selection)).bytes).toEqual(new Uint8Array([1, 2, 3]));
});

it("rejects a missing selection rather than falling back to a different conversion", async () => {
  await expect(readPrinterProfile({ id: "missing", name: "Press.icc" })).rejects.toThrow("Please choose the file again");
});

it("rejects unavailable storage for imports and exports", async () => {
  vi.stubGlobal("indexedDB", undefined);
  await expect(savePrinterProfile({ name: "Press.icc", bytes: new Uint8Array([1]) })).rejects.toThrow();
  await expect(readPrinterProfile({ id: "missing", name: "Press.icc" })).rejects.toThrow();
});

it("reports a refused write instead of returning a dangling selection", async () => {
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  await expect(savePrinterProfile({ name: "Press.icc", bytes: new Uint8Array([1]) })).rejects.toThrow("full");
});
