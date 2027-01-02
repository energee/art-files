import { vi } from "vitest";

// Use the suite's own filesystem (including real disk-backed races). The
// Rust tests cover advisory locking, ownership, and orphan recognition.
export async function acquireSaveLock(path: string) {
  const { open, remove } = await import("@tauri-apps/plugin-fs");
  try {
    const handle = await open(path, { write: true, createNew: true });
    return {
      interrupted: false,
      sync: vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined),
      lock: { async close() { await handle.close(); await remove(path); } },
    };
  } catch (error) {
    if (/EEXIST|already exists/i.test(String(error))) return null;
    throw error;
  }
}
