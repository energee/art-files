import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Choice } from "@/model/layers";
import { readJson } from "@/settings";

type PickCount = [value: string, count: number];

function historyFor(key: string): PickCount[] {
  const saved = readJson(key);
  if (!Array.isArray(saved)) return [];
  return saved.filter((row): row is PickCount => Array.isArray(row)
    && typeof row[0] === "string" && Number.isSafeInteger(row[1]) && row[1] > 0);
}

function rememberPick(key: string, value: string) {
  const history = historyFor(key);
  const index = history.findIndex(([v]) => v === value);
  const count = index < 0 ? 0 : history.splice(index, 1)[0][1];
  // Stable sort leaves the latest pick first among equal counts, even when
  // two selections happen in the same millisecond.
  history.unshift([value, count + 1]);
  history.sort((a, b) => b[1] - a[1]);
  try { localStorage.setItem(key, JSON.stringify(history)); }
  catch { /* A blocked or full preference store must not prevent selection. */ }
}

/** The inspector stages a draft; the label applies edits live. Both keep focus
 *  in the input and commit the value (not the displayed title) on selection. */
export function useChoiceList(fieldId: string, choices: Choice[] | undefined, typed: string, filter: boolean,
  commit: (value: string) => void, label?: string) {
  const { t } = useTranslation();
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const key = `labellab.choiceUsage.${fieldId}`;
  const open = !!choices?.length;
  // Snapshot on open: filtering must not reshuffle the active option.
  const ranks = useMemo(() => open
    ? new Map(historyFor(key).map(([value], i) => [value, i]))
    : null, [key, open]);
  const ordered = useMemo(() => {
    if (!choices || !ranks?.size) return choices;
    const rank = (choice: Choice) => ranks.get(choice.value) ?? ranks.size;
    return [...choices].sort((a, b) => rank(a) - rank(b));
  }, [choices, ranks]);
  const value = typed.trim();
  const needle = filter ? value.toLowerCase() : "";
  const shown = needle ? ordered?.filter((c) => `${c.title ?? ""} ${c.value}`.toLowerCase().includes(needle)) : ordered;
  const novel = !!value && open && !choices.some((c) => c.value === value);
  const count = (shown?.length ?? 0) + Number(novel);
  const activeIndex = active >= 0 && active < count ? active : -1;
  useLayoutEffect(() => {
    if (activeIndex >= 0) list.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function pick(text: string) {
    rememberPick(key, text);
    commit(text);
  }

  function option(text: string, caption: string, index: number, custom = false) {
    return (
      <li key={text} id={`${id}-opt-${index}`} role="option" aria-selected={index === activeIndex}
        data-choice={custom ? undefined : ""} data-novel={custom ? "" : undefined}
        // Keep focus through the press. Commit on click, never on a scroll gesture.
        onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
        onClick={() => pick(text)}
        className={cn("cursor-default rounded-sm px-2 py-1 text-xs touch:flex touch:min-h-tap touch:items-center",
          custom && "text-muted-foreground", index === activeIndex ? "bg-accent" : "hover:bg-accent")}>
        {caption}
      </li>
    );
  }

  return {
    reset: () => setActive(-1),
    input: {
      role: "combobox", "aria-expanded": open, "aria-autocomplete": "list" as const,
      "aria-controls": open ? `${id}-list` : undefined,
      "aria-activedescendant": open && activeIndex >= 0 ? `${id}-opt-${activeIndex}` : undefined,
    },
    onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
      if (!open || e.nativeEvent.isComposing || e.keyCode === 229
        || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const down = e.key === "ArrowDown";
        setActive(activeIndex < 0 ? (down ? 0 : count - 1) : (activeIndex + (down ? 1 : -1) + count) % count);
      } else if (e.key === "Enter" && activeIndex >= 0) {
        pick(shown?.[activeIndex]?.value ?? value);
      } else return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    },
    list: open && shown && (
      <ul ref={list} id={`${id}-list`} role="listbox" aria-label={label} aria-labelledby={label ? undefined : `${fieldId}-label`}
        className="max-h-48 w-full overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
        {shown.map((c, i) => option(c.value, c.title ?? c.value, i))}
        {novel && option(value, t("Use “{{value}}”", { value }), shown.length, true)}
      </ul>
    ),
  };
}
