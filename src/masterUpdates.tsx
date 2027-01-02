import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ResolvedMaster } from "@/masters";
import { nativeModifiedAt } from "@/files";
import { useStableCallback } from "@/useStableCallback";

export type MasterRevision = ResolvedMaster & { handle?: FileSystemFileHandle; modified?: Promise<number | undefined> };

/** Start the timestamp read at the file boundary, not when a possibly
 * long-running review is accepted. Never bless a newer disk copy as ours. */
export function atRead(revision: MasterRevision): MasterRevision {
  if (!revision.path || revision.modified) return revision;
  if (revision.version?.modifiedAt != null) return { ...revision, modified: Promise.resolve(revision.version.modifiedAt) };
  const modified = nativeModifiedAt(revision.path).then((mtime) => mtime ?? undefined, () => undefined);
  return { ...revision, modified };
}
type Listener = (revision: MasterRevision) => void;
const Updates = createContext<Set<Listener> | null>(null);

/** Publish the actual successful write. Re-reading the library by ID could
 * return a different file, and a cache refresh is not itself a new version. */
export function MasterUpdatesProvider({ children }: { children: ReactNode }) {
  const [listeners] = useState(() => new Set<Listener>());
  return <Updates.Provider value={listeners}>{children}</Updates.Provider>;
}

export function useMasterUpdates(receive: Listener) {
  const listeners = useContext(Updates);
  const onWrite = useStableCallback(receive);
  useEffect(() => {
    listeners?.add(onWrite);
    return () => { listeners?.delete(onWrite); };
  }, [listeners, onWrite]);
  return (revision: MasterRevision, includeSelf = false) => {
    const saved = atRead(revision);
    if (includeSelf) onWrite(saved);
    listeners?.forEach((listener) => { if (listener !== onWrite) listener(saved); });
  };
}
