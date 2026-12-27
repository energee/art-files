// useEditorToasts.ts — the toast ids of one editor tab, and which of its toasts
// close with it.
import { useCallback, useEffect, useId } from "react";
import { notify } from "@/notify";

/** The toast sources (toastId) that report on an editor's own content and go
 *  with its tab: its warnings, and the Switched notice whose Undo acts on it. */
const TAB_TOASTS = ["label-warning", "restore-warning", "image-warning", "switched"] as const;

export function useEditorToasts() {
  // Each one-off error, and each open, save or load message that stays until
  // closed, owns one toast id in this editor, so a repeat replaces it instead of
  // stacking another (notify.ts). A Saved toast fades on its own and needs no
  // id; a Switched toast has one so a second switch replaces the first.
  const toastBase = useId();
  const toastId = useCallback((source: string) => `${toastBase}:${source}`, [toastBase]);
  // A warning about this editor's own content (the label or master it opened,
  // the master it saved) goes with the tab, and so does the Switched notice, as
  // its Undo would act on a closed editor. Load and save failures stay up: no
  // other part of the editor reports them.
  useEffect(() => () => {
    for (const source of TAB_TOASTS) notify.dismiss(toastId(source));
  }, [toastId]);
  const reportLoadError = (text: string) => { notify.error(text, { id: toastId("load-error") }); };
  return { toastId, reportLoadError };
}
export type EditorToasts = ReturnType<typeof useEditorToasts>;
