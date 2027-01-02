// CommandMenu.tsx — ⌘K palette exposing the app's actions. This module stays
// small and eager (the Command type, shortcutOf, the ⌘K listener); the
// palette itself, and cmdk with it, loads on the first ⌘K (#410).
import { Suspense, lazy, memo, useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "@/i18n";
import { dialogOpen, isMacOS, shortcutLabel } from "@/keys";
import { DialogLoadFailed, DialogLoading } from "@/components/LazyDialog";
import type { CheckedState } from "@/components/AppMenu";

// A palette chunk that fails to load says so in a dialog ⌘K or Escape closes,
// instead of unmounting the editor (see App's CanView).
type CommandPaletteProps = Parameters<typeof import("@/components/CommandPalette").CommandPalette>[0];
const CommandPalette = lazy<ComponentType<CommandPaletteProps>>(() => import("@/components/CommandPalette").then(
  (m) => ({ default: m.CommandPalette }),
  (err: unknown) => ({
    default: function PaletteLoadFailed({ onOpenChange }: CommandPaletteProps) {
      const { t } = useTranslation();
      return <DialogLoadFailed title={t("Commands")} what={t("The command palette")} err={err} open onOpenChange={onOpenChange} />;
    },
  })));

/** One entry in the app's command table (see App's `commands`). `key` is the
 *  bare key that fires it, `shortcut` the glyphs shown to the user — separate
 *  fields because some shortcuts (like native field undo) need special handling. */
export interface Command {
  /** Stable lookup key. A label can change with state (Save Master… reads
   *  Save Variant… on a variant), so surfaces address a command by id,
   *  never by what it reads. */
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  key?: string;
  /** Modifiers `key` needs. Omitted = a bare key (Figma style). */
  mods?: "⌘" | "⇧⌘";
  /** Display-only override, for a shortcut this table does not dispatch
   *  (undo/redo have their own listener). Anything with a `key` derives its
   *  glyphs from the binding instead — see shortcutOf. */
  shortcut?: string;
}

/** The glyphs to show for a command, derived from the key it actually fires
 *  on so the two cannot drift. */
export const shortcutOf = (c: Command, mac = isMacOS()) => {
  const keys = c.shortcut ?? (c.key ? `${c.mods ?? ""}${c.key.toUpperCase()}` : undefined);
  return keys ? (mac ? keys : shortcutLabel(keys, false)) : undefined;
};

export const CommandMenu = memo(function CommandMenu(props: { actions: Command[]; checked?: CheckedState }) {
  // Drop the search and modal immediately. An exit animation can stall
  // indefinitely when WebKit suspends the window.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return;
      // Before the lazy dialog mounts, Escape must still cancel opening it.
      // Once mounted, the dialog and its nested pickers own Escape.
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && document.querySelector("[data-palette-loading]")) {
        e.preventDefault();
        setOpen(false);
        return;
      }
      // Lower-cased: with Caps Lock on, Windows and Linux report "K" (#787).
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        // Toggle, but never open while a modal dialog is open (#237, #244);
        // with the palette itself open, ⌘K closes it. Read the DOM now, at
        // the key press — a state updater may run later, during render.
        const blocked = dialogOpen();
        setOpen((wasOpen) => !wasOpen && !blocked);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, []);
  return !open ? null : (
    <Suspense fallback={<div data-palette-loading=""><DialogLoading /></div>}>
      <CommandPalette onOpenChange={setOpen} actions={props.actions} checked={props.checked} />
    </Suspense>
  );
});
