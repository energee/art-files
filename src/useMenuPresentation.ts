import { useLayoutEffect, useRef, type RefObject } from "react";
import type { CheckedState } from "@/components/AppMenu";
import type { Command } from "@/components/CommandMenu";

interface Menu {
  actions: Command[];
  checked: CheckedState;
}

/** Pointer moves and keystrokes replace handlers, not usually the visible
 * rows. Compare the fields used by both menus instead of serializing every
 * command. Check state is meaningful only for a command in this table. */
function samePresentation(menu: Menu, commands: Command[], checked: CheckedState) {
  if (menu.actions.length !== commands.length) return false;
  for (let i = 0; i < commands.length; i++) {
    const a = menu.actions[i], b = commands[i];
    if (a.id !== b.id || a.label !== b.label || a.disabled !== b.disabled || a.key !== b.key ||
        a.mods !== b.mods || a.shortcut !== b.shortcut || menu.checked[a.id] !== checked[b.id]) return false;
  }
  return true;
}

function menuAction({ id, label, disabled, key, mods, shortcut }: Command, latest: RefObject<Command[]>): Command {
  return {
    id, label, disabled, key, mods, shortcut,
    run() {
      const current = latest.current.find(c => c.id === id);
      if (current && !current.disabled) current.run();
    },
  };
}

export function useMenuPresentation(commands: Command[], checked: CheckedState, latest: RefObject<Command[]>): Menu {
  const committed = useRef<Menu | null>(null);
  const menu = committed.current && samePresentation(committed.current, commands, checked)
    ? committed.current
    : { checked, actions: commands.map(command => menuAction(command, latest)) };
  useLayoutEffect(() => {
    committed.current = menu;
    latest.current = commands;
  });
  return menu;
}
