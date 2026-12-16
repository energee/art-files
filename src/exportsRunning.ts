// exportsRunning.ts — the exports still writing, across the whole app, and how
// many have failed. useExport counts each run in and out here, and a quit
// waits on this count (TabsShell's readyToExit). It lives outside the tabs on
// purpose: closing a tab unmounts its editor, but its export goes on writing
// and must still hold the quit (#765).
import { useSyncExternalStore } from "react";

let running = 0;
let failures = 0;
const readers = new Set<() => void>();
const subscribe = (onChange: () => void) => {
  readers.add(onChange);
  return () => { readers.delete(onChange); };
};
const tell = () => { for (const read of readers) read(); };

/** How many exports are writing now. */
export const exportsRunning = () => running;
/** Failed exports so far: a held quit compares this before and after its wait. */
export const exportFailures = () => failures;

/** An export run began. Pair every call with exportEnded. */
export function exportBegan() { running++; tell(); }
/** An export run ended; `failed` when it threw rather than saved or was cancelled. */
export function exportEnded(failed: boolean) {
  running--;
  if (failed) failures++;
  tell();
}

/** True while any export is writing; re-renders when that changes. */
export const useAnyExporting = () => useSyncExternalStore(subscribe, exportsRunning) > 0;
