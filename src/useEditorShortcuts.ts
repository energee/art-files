import { useEffect, type RefObject } from "react";
import type { Command } from "@/components/CommandMenu";
import { commitFieldDraft, dialogOpen, isTypingTarget, keyOwner } from "@/keys";
import { useStableCallback } from "@/useStableCallback";

const steps: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

type Shortcuts = {
  active: boolean;
  commands: RefObject<Command[]>;
  editing: boolean;
  nudge: (dx: number, dy: number, held: boolean) => void;
  editSelected: (target: EventTarget | null) => boolean;
};

/** One document listener for the front editor. Native field undo, IME input
 * and keys already claimed by a control never reach the canvas. */
export function useEditorShortcuts({ active, commands, editing, nudge, editSelected }: Shortcuts) {
  const runAfterDraft = (id: string) => {
    // A blur may replace the document, enable a command or change the
    // available export modes. Read the committed table, not the old closure.
    commitFieldDraft();
    const command = commands.current.find(c => c.id === id);
    if (command && !command.disabled) command.run();
  };
  const onKey = useStableCallback((event: KeyboardEvent) => {
    if (!active || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    // The Layers list owns Alt+arrows even at an end where reordering is a
    // no-op. An attempt to move a row must never move its artwork instead.
    if (event.altKey && (!steps[event.key] || event.metaKey || event.ctrlKey
      || (event.target as Element | null)?.closest?.("[data-layer-id]"))) return;
    const key = event.key.toLowerCase();
    const modified = event.metaKey || event.ctrlKey;
    if (modified && (key === "z" || key === "y")) {
      if (isTypingTarget(event.target) || dialogOpen()) return;
      event.preventDefault();
      if (!event.repeat) runAfterDraft(key === "y" || event.shiftKey ? "redo" : "undo");
      return;
    }
    if (!modified) {
      if (event.key === "Enter") {
        if (!event.shiftKey && !event.repeat && !editing && !dialogOpen() && editSelected(event.target)) event.preventDefault();
        return;
      }
      const step = steps[event.key];
      const remove = event.key === "Delete" || event.key === "Backspace";
      if (step || remove) {
        if (editing || keyOwner(event.target) || dialogOpen()) return;
        if (step) {
          event.preventDefault();
          const by = event.altKey ? 0.1 : event.shiftKey ? 10 : 1;
          nudge(step[0] * by, step[1] * by, event.repeat);
        } else {
          // Layer rows move focus themselves after deletion. A toolbar or
          // toast action is never an implicit request to remove artwork.
          if (event.repeat || (event.target as Element | null)?.closest?.("[data-layer-id], button, [data-sonner-toaster]")) return;
          const command = commands.current.find(c => c.id === "layer-remove");
          if (!command || command.disabled) return;
          event.preventDefault();
          command.run();
        }
        return;
      }
      if (event.shiftKey) return;
      const owner = keyOwner(event.target);
      if (owner && owner !== "widget") return;
    }
    // Modified commands such as Save remain available from editable fields.
    const mods = modified ? (event.shiftKey ? "⇧⌘" : "⌘") : undefined;
    const command = key === "+" && modified
      ? commands.current.find(c => c.id === "zoom-in")
      : commands.current.find(c => c.key === key && c.mods === mods);
    if (!command) return;
    // Even a disabled Save belongs to the app, never the browser's Save Page.
    event.preventDefault();
    if (dialogOpen() || (event.repeat && command.id !== "zoom-in" && command.id !== "zoom-out")) return;
    runAfterDraft(command.id);
  });
  useEffect(() => {
    if (!active) return;
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, onKey]);
  return runAfterDraft;
}
