// useMasterFile.ts — which .master file this document's master belongs to, and
// whether the master has changed since it was opened or saved. Saving it is
// useMasterSave.ts; switching to another one is useMasterLibrary.ts.
import { useMemo, useRef, useState } from "react";
import type { MasterSaveTarget } from "@/masters";
import { type Doc, masterDiff } from "@/model/edit";
import { useFileBaseline } from "@/useProjectSave";

export function useMasterFile(doc: Doc) {
  const { master, label } = doc;
  // The master as of the last open/save — the baseline the "unsaved master
  // edits" dot (Save Master) compares against, itemised by masterChanges.
  const pristineMaster = useRef(doc.master);
  // Bumped by every save/open so the memo below re-reads the ref.
  const [savedTick, repaintMasterDirty] = useState(0);
  // The dirty flag is a cheap stand-in for the Save Master review's list
  // (useMasterSave's masterChangeList): the template moved, or the label holds
  // an override that a save could offer to promote. A typed value doesn't set
  // it, though the review would list that too.
  // It enables File → Save Master… (so overrides can still be promoted) and
  // can do so for an override that happens to equal what the master already
  // says — that save then goes ahead without the review. The picker's pink
  // button reads templateMoved alone: an override is this beer's, saved by ⌘S.
  // Only the master compare is worth memoizing, and it depends on `master`
  // alone — keeping `label.overrides` out of the deps stops a drag's
  // per-pointermove override writes from re-walking the whole master.
  const templateMoved = useMemo(
    () => masterDiff(pristineMaster.current, master),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [master, savedTick]);
  const masterDirty = templateMoved || Object.keys(label.overrides ?? {}).length > 0;

  /** useProjectSave's save-identity pattern, for the .master this document's
   *  master was last saved to or opened from — tagged with that master's id, since
   *  undo can swap the document's master without touching these refs. Read
   *  them only through saveTargetFor (#78). */
  const masterFileHandle = useRef<MasterSaveTarget<FileSystemFileHandle> | null>(null);
  const masterFilePath = useRef<MasterSaveTarget<string> | null>(null);
  const masterBaseline = useFileBaseline();
  /** Bind Save Master to a desktop file (or to none), starting its baseline. */
  const bindMasterPath = (id: string, path?: string | null) => {
    masterFilePath.current = path ? { id, target: path } : null;
    masterBaseline.record(path ?? null);
  };
  return {
    pristineMaster, savedTick, repaintMasterDirty, templateMoved, masterDirty,
    masterFileHandle, masterFilePath, masterBaseline, bindMasterPath,
  };
}
export type MasterFile = ReturnType<typeof useMasterFile>;
