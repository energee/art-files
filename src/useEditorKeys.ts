// useEditorKeys.ts — the editor's keys: undo and redo, the command table's
// keys, Enter to edit the selected layer, the arrow-key nudge, and Delete. All
// listen on the document, and only the tab in front answers. The keys that
// close Layers and Settings are in useEditorPanels.ts.
import { type RefObject, useEffect, useRef } from "react";
import { commitFieldDraft, dialogOpen, isTypingTarget, keyOwner } from "@/keys";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorCommands } from "@/useEditorCommands";
import type { LayerGestures } from "@/useLayerGestures";
import type { LayerSelection } from "@/useLayerSelection";
import type { PreviewView } from "@/usePreviewView";
import { useStableCallback } from "@/useStableCallback";

/** Shift + an arrow key moves the selection this many points instead of one —
 *  the coarse step, as in every design tool. */
const NUDGE_SHIFT_PT = 10;

export function useEditorKeys({ activeRef, edits, layerSelection, preview, commandsRef, nudge }: {
  /** Which instance the listeners below belong to. */
  activeRef: RefObject<boolean>;
  edits: DocumentEdits;
  layerSelection: Pick<LayerSelection, "selected" | "inspected" | "editContent">;
  preview: Pick<PreviewView, "previewRef" | "editSession" | "editSessionRef">;
  commandsRef: EditorCommands["commandsRef"];
  nudge: LayerGestures["nudge"];
}) {
  const { undo, redo, canUndo, canRedo, mutating } = edits;
  const { selected, inspected, editContent } = layerSelection;
  const { previewRef, editSession, editSessionRef } = preview;
  // ⌘Z / ⇧⌘Z (and ⌘Y) for the history, marking the document dirty like the
  // menu commands do. Inert while a text field has focus — there the
  // browser's own per-field undo is the one the user means — or a modal
  // dialog is open, which must not change the canvas behind it (#225, #244).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return; // a hidden tab owns no shortcuts
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      if (!e.metaKey && !e.ctrlKey) return;
      if (isTypingTarget(e.target) || dialogOpen()) return;
      e.preventDefault();
      // History moves bypass `edit`; without mutating, ⌘Z after a save left the tab clean (#76).
      // Nothing to step over is a no-op, as the disabled menu item is.
      const redoing = key === "y" || e.shiftKey;
      if (redoing ? canRedo : canUndo) mutating(redoing ? redo : undo)();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutating only calls state setters and reads a ref; a stale copy is equivalent
  }, [undo, redo, canUndo, canRedo]);

  // Figma-style bare keys plus the ⌘-modified file and export commands.
  // Registered once — reads the table through a ref.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.altKey) return;
      const mods = e.metaKey || e.ctrlKey ? (e.shiftKey ? "⇧⌘" : "⌘") : undefined;
      if (!mods && e.shiftKey) return;
      // The BARE keys (1/2/3/4/r/g) stand aside where they are someone else's
      // input: a text field, a dialog, or a popup — a menu, a Select's
      // typeahead, the inspector. The ⌘ shortcuts stay live in fields and
      // popups — ⌘S saves from inside a field.
      if (!mods) {
        const owner = keyOwner(e.target);
        if (owner && owner !== "widget") return;
      }
      // ⌘+ is Zoom In as well as ⌘=: "+" is Shift+= on a US keyboard (so it
      // arrives as ⇧⌘) and a key of its own on many others.
      const lookup = () => e.key === "+" && mods
        ? commandsRef.current.find((c) => c.id === "zoom-in")
        : commandsRef.current.find((c) => c.key === e.key.toLowerCase() && c.mods === mods);
      if (!lookup()) return;
      // The key is the app's even while its command is disabled: ⌘S on a
      // clean document must not fall through to the browser's Save Page.
      e.preventDefault();
      // Nor does a modal dialog let ⌘W, ⌘S… reach the tab behind it (#244).
      if (dialogOpen()) return;
      // Looked up again after the commit: a draft can dirty the document and
      // enable the command, and it must run against the committed doc. (The
      // phone header's Undo and Redo do the same, through runAfterDraft.)
      commitFieldDraft();
      const cmd = lookup();
      if (cmd && !cmd.disabled) cmd.run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [activeRef, commandsRef]);

  // Enter edits the current value from the canvas. Focused controls (including
  // a Layers row's own Enter action) always keep their native activation.
  const editSelected = useStableCallback((e: KeyboardEvent) => {
    if (!activeRef.current || e.key !== "Enter" || e.repeat || e.defaultPrevented
      || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.isComposing
      || (e.target !== document.body && e.target !== previewRef.current?.getPageElement())
      || dialogOpen() || selected.length !== 1
      || !inspected || inspected.layer.kind === "image" || editSession) return;
    e.preventDefault();
    editContent(inspected.layer.id);
  });
  useEffect(() => {
    document.addEventListener("keydown", editSelected);
    return () => document.removeEventListener("keydown", editSelected);
  }, [editSelected]);

  // Arrow-key nudge for the selection: 1pt a press, 10pt with shift. Inert
  // while typing, like undo and the bare-key commands; registered once and
  // reading the live move through a ref, like the command table.
  const nudgeRef = useRef<(dx: number, dy: number, held: boolean) => void>(() => {});
  nudgeRef.current = nudge;
  useEffect(() => {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // ⌘← is "go back", not a nudge
      const step = steps[e.key];
      if (!step) return;
      // A field, popup, the inspector or a roving-focus widget owns the arrow
      // keys while it holds focus: nudging the canvas behind an open Select
      // (and eating the key the list needs) is never what the arrow meant.
      // A modal dialog blocks the canvas wherever focus is (#244), and an
      // in-place session keeps its layer still.
      if (keyOwner(e.target) || dialogOpen() || editSessionRef.current) return;
      // Already handled on the way up — the 3D can's OrbitControls pan and
      // rotate on the arrows and preventDefault them.
      if (e.defaultPrevented) return;
      e.preventDefault();
      const by = e.shiftKey ? NUDGE_SHIFT_PT : 1;
      nudgeRef.current(step[0] * by, step[1] * by, e.repeat);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [activeRef, editSessionRef]);

  // Delete / Backspace removes the selected layers (the Remove Layer
  // command) when focus is on the canvas or the page and no in-place
  // session is open. Gated like the nudge:
  // a field, popup, the inspector or a widget owns the key, and so does a
  // focused Layers row, which removes with its own focus hand-off. So does
  // any other focused button (a toolbar control) and anything inside the
  // toast region (its buttons, and the toasts and list focus lands on). Sonner
  // removes a toast after its action runs, which drops focus onto the page, so
  // an action that selects a layer must move focus itself (focusContentField).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current || (e.key !== "Delete" && e.key !== "Backspace")) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (keyOwner(e.target) || dialogOpen() || editSessionRef.current) return;
      if ((e.target as Element | null)?.closest?.("[data-layer-id], button, [data-sonner-toaster]")) return;
      const cmd = commandsRef.current.find((c) => c.id === "layer-remove");
      if (!cmd || cmd.disabled) return;
      e.preventDefault();
      cmd.run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [activeRef, commandsRef, editSessionRef]);
}
