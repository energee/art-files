import { bytesPart } from "../src/filePickers";

interface MemoryFileHandle {
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<{
    write: (bytes: Uint8Array) => Promise<void>;
    close: () => Promise<void>;
    abort: () => Promise<void>;
  }>;
}

/** Browser writes are staged: getFile must keep returning committed bytes
 * until close. A fresh File also needs the same lastModified on every read. */
export function memoryFileHandle(name: string, options: {
  bytes?: Uint8Array;
  write?: (bytes: Uint8Array) => unknown;
  close?: () => unknown;
} = {}): MemoryFileHandle {
  let committed = options.bytes ?? new Uint8Array();
  let modifiedAt = 1;
  let locked = false;
  return {
    name,
    getFile: async () => new File([bytesPart(committed)], name, { lastModified: modifiedAt }),
    createWritable: async () => {
      if (locked) throw new DOMException("Another writer holds this file", "NoModificationAllowedError");
      locked = true;
      let staged = committed;
      return {
        write: async (bytes) => { await options.write?.(bytes); staged = bytes; },
        close: async () => {
          await options.close?.();
          committed = staged;
          modifiedAt++;
          locked = false;
        },
        abort: async () => { locked = false; },
      };
    },
  };
}
