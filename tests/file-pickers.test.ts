// file-pickers.test.ts — the one Uint8Array → BlobPart cast (#417): Blob,
// File and FileSystemWritableFileStream writes all go through bytesPart.
import { expect, it, vi } from "vitest";
import { bytesPart, writeHandle } from "@/filePickers";

// Use a view into a larger buffer: sentinel bytes must never reach the file.
const bytes = new Uint8Array([99, 0, 1, 2, 254, 255, 99]).subarray(1, 6);

it("bytesPart keeps the bytes a Blob or File is built from", async () => {
  expect(new Uint8Array(await new Blob([bytesPart(bytes)]).arrayBuffer())).toEqual(bytes);
  const file = new File([bytesPart(bytes)], "a.png", { type: "image/png" });
  expect(file.type).toBe("image/png");
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
});

it("writeHandle writes the bytes themselves, not a Blob", async () => {
  const writes: unknown[] = [];
  const close = vi.fn();
  const handle = {
    createWritable: async () => ({ write: async (b: unknown) => { writes.push(b); }, close }),
  } as unknown as FileSystemFileHandle;
  await writeHandle(handle, bytes);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toBe(bytes);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["write", "close"] as const)("writeHandle aborts a failed %s without replacing its original error", async (step) => {
  const error = new DOMException("Storage operation interrupted", "AbortError");
  const writable = {
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockRejectedValue(new Error("Stream already errored")),
  };
  writable[step].mockRejectedValue(error);
  const handle = { createWritable: async () => writable } as unknown as FileSystemFileHandle;
  await expect(writeHandle(handle, bytes)).rejects.toBe(error);
  expect(writable.abort).toHaveBeenCalledOnce();
  if (step === "write") expect(writable.close).not.toHaveBeenCalled();
});
