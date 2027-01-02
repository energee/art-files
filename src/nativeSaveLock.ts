import { invoke, Resource } from "@tauri-apps/api/core";

/** Closing the resource releases the native guard. A process crash also
 * releases it, leaving a recognizable marker for the next save. */
export async function acquireSaveLock(path: string, stagedPath: string, pairedWith?: string) {
  const lease = await invoke<{ rid: number; interrupted: boolean } | null>("acquire_save_lock", { path, stagedPath, pairedWith });
  return lease && {
    interrupted: lease.interrupted,
    lock: new Resource(lease.rid),
    sync: (path: string) => invoke<void>("sync_save_file", { rid: lease.rid, path }),
  };
}
