import { memo, useState, type RefObject } from "react";
import { Plus, X } from "lucide-react";
import { useTranslation } from "@/i18n";
import { shortcutLabel } from "@/keys";
import { cn } from "@/lib/utils";
import { unsaved, type Tab } from "@/tabs";

interface Props {
  tabs: readonly Tab[];
  active: number;
  activate: (id: number) => void;
  close: (id: number) => void;
  add: () => void;
  refocus: RefObject<number | null>;
}

// Arrow keys move focus, not the active editor. Tab leaves the entire strip;
// on re-entry the selected document is the one keyboard stop again.
export const DocumentTabs = memo(function DocumentTabs({ tabs, active, activate, close, add, refocus }: Props) {
  const { t } = useTranslation();
  const [focused, setFocused] = useState<number | null>(null);
  return (
    <div data-tab-strip className="flex h-9 touch:h-auto shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-sidebar px-2">
      <div role="tablist" aria-label={t("Open documents")} className="flex shrink-0 items-center gap-1.5"
        onBlur={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setFocused(null); }}
        onKeyDown={e => {
          if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229
            || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
          const index = Array.prototype.indexOf.call(buttons, e.target);
          if (index < 0) return;
          let next: number;
          switch (e.key) {
            case "Delete":
            case "Backspace":
              e.preventDefault();
              refocus.current = index;
              setFocused(null);
              close(tabs[index].id);
              return;
            case "ArrowRight": next = (index + 1) % tabs.length; break;
            case "ArrowLeft": next = (index - 1 + tabs.length) % tabs.length; break;
            case "Home": next = 0; break;
            case "End": next = tabs.length - 1; break;
            default: return;
          }
          e.preventDefault();
          buttons[next].focus();
        }}>
        {tabs.map((tab, index) => {
          const selected = tab.id === active;
          const dirty = unsaved(tab);
          return (
            <div key={tab.id} role="presentation"
              onClick={e => { if (e.target === e.currentTarget) activate(tab.id); }}
              className={cn("group flex h-6.5 touch:h-auto min-w-0 max-w-48 shrink-0 items-center gap-1 rounded-md px-2.5",
                selected ? "bg-primary-soft text-primary-text font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              <button role="tab" id={`document-tab-${tab.id}`} aria-controls={`document-panel-${tab.id}`}
                aria-selected={selected} aria-keyshortcuts="Delete Backspace"
                tabIndex={tab.id === (focused ?? active) ? 0 : -1}
                onFocus={() => setFocused(tab.id)}
                onClick={e => {
                  refocus.current = e.detail === 0 && !selected ? index : null;
                  // A pointer click leaves arrows available for canvas nudges.
                  if (e.detail > 0) e.currentTarget.blur();
                  activate(tab.id);
                }}
                title={tab.filePath ?? tab.title}
                aria-label={dirty ? t("{{name}} (unsaved changes)", { name: tab.title }) : undefined}
                className="min-w-0 flex-1 truncate rounded-sm text-left text-xs touch:min-h-tap touch:min-w-tap outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {tab.title}
              </button>
              {/* A tablist owns tabs only. Delete closes a focused tab, and
                  touch activates an inactive tab before exposing its close target. */}
              <button aria-hidden="true" tabIndex={-1} onClick={() => close(tab.id)}
                className={cn(
                  "relative rounded p-0.5 outline-none hover:bg-foreground/10 after:absolute after:-inset-2 after:content-['']",
                  !dirty && ["group-hover:opacity-100", selected ? "opacity-40" : "pointer-events-none opacity-0 group-hover:pointer-events-auto"],
                  selected ? "touch:flex touch:size-tap touch:items-center touch:justify-center touch:gap-0.5 touch:p-0 touch:after:hidden" : "touch:pointer-events-none",
                )}>
                {dirty && <span className="mx-0.5 block size-2 rounded-full bg-current group-hover:hidden" aria-hidden="true" />}
                <X className={cn("size-3", dirty && "hidden group-hover:block", dirty && selected && "touch:block")} />
              </button>
            </div>
          );
        })}
      </div>
      <button onClick={e => { refocus.current = e.detail === 0 ? tabs.length : null; add(); }}
        aria-label={t("New tab")} title={t("New tab ({{shortcut}})", { shortcut: shortcutLabel("⌘N") })}
        className="grid size-6.5 shrink-0 place-items-center rounded-md touch:size-tap text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <Plus className="size-4" />
      </button>
    </div>
  );
});
