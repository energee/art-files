import { isMacOS, shortcutLabel } from "@/keys";
// LayerList.tsx — the ONE Layers list of the master-as-layers redesign
// (spec: docs/superpowers/specs/2026-09-04-master-as-layers-design.md, "UI"
// and "Removed"). A flat list of the resolved layers, FRONT TO BACK (the
// caller hands rows in draw order, back to front, and this component
// reverses them), no Document group — background and mask are the two
// bottom rows like any other. Each row: kind icon, name (double-click or the
// row menu to rename inline), a variant badge when a variant adds or changes
// the layer (its row dimmed while that variant is off), a lock on a locked
// row (click to unlock, or hover/focus an unlocked desktop row to lock), then
// the Show eye. The list is for building a
// label, so it carries no mark for what the label changed from its master;
// the Save Master review lists that.
// Right-click a row for the complete list of layer actions: Rename, Duplicate, Hide,
// Lock (not on page art), Bring Forward, Send Backward, Reset to Master and
// Remove. It selects the row as it opens, unless the row is part of the
// selection, and the caller applies each action to the whole selection.
// Remove is also the Delete key and the inspector header's button.
// On a touch screen a long-press opens the same menu, and a row drags by its
// grip at the right end, so a finger on the rest of the row scrolls the list.
// On a touch screen the row menu starts with Select, which turns on selection
// mode (announced, not shown): each row tap then toggles that row (a
// Shift-click still selects a range), until App ends the mode.
// The header carries the title and the "Add layer" menu.
//
// Props-only: no app state, no model imports beyond types. Every write goes
// out through a callback — the caller decides where it lands (master or the
// variant that owns the layer; spec: "Editing target selector" removed).
import { gestureIds, modsOf, type SelectMods } from "@/selection";
import { Eye, EyeOff, GripVertical, Lock, LockOpen, Plus } from "lucide-react";
import { KIND_ICONS, layerIcon, PlateStack } from "./icons";
import { memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AddLayerKind } from "@/model/layers";
import { rowDraws, type LayerRow } from "@/model/rows";
import { useRowHovered, type LayerHover } from "./layerHover";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n";
import { COARSE, useMedia } from "@/usePhoneLayout";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
// No shadcn wrapper for it; its Popup/Item parts are the Menu ones, so the
// dropdown's content and items render inside it unchanged.
import { ContextMenu } from "@base-ui/react/context-menu";
import {
  SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

export interface LayerListProps {
  /** DRAW ORDER, back to front — exactly `Master.layers` plus any
   *  variant-added layers after them. The list renders them reversed, front
   *  to back, the way a layers panel reads. */
  rows: LayerRow[];
  selected: readonly string[];
  hover?: LayerHover;
  onSelect: (id: string, mods: SelectMods) => void;
  /** Visibility (`enabled`) and canvas lock. Hidden layers never draw
   *  (recorded, undoable — there is no session-only hide); locked layers
   *  cannot be dragged, resized or nudged on the canvas. */
  onToggle: (id: string, prop: "enabled" | "locked", value: boolean) => void;
  /** Inline rename committed (trimmed, non-empty, changed). */
  onRename: (id: string, name: string) => void;
  /** The Layer menu opens the same inline editor as a double-click. */
  renameSelected?: React.Ref<() => void>;
  onDuplicate: (id: string) => void;
  /** Enter on the sole selected nonimage row opens its value editor. */
  onEditContent?: (id: string) => void;
  /** Distance through the owning container’s draw order: positive = toward
   *  the front (up the visible list), negative = toward the back. */
  onReorder: (id: string, delta: number) => void;
  /** Adds to the version the master Select names — a variant when one is
   *  switched to, the base master otherwise. It used to offer a submenu per
   *  variant; the Select decides now, so there is one Add layer. */
  onAdd: (kind: AddLayerKind) => void;
  /** Where focus goes when the Add layer menu closes; its own button when
   *  unset. App sets the Layers toggle on a phone, where adding closes the
   *  Layers overlay and that button goes inert with it. */
  addFocus?: React.RefObject<HTMLElement | null>;
  /** The row menu's Remove, and the Delete/Backspace key on a selected row. */
  onRemove: (id: string) => void;
  /** The row menu's Reset to Master: drop this label's design overrides on
   *  the layer (and the rest of the selection), keeping its content. */
  onReset: (id: string) => void;
  /** Layers whose filled value is invalid (it blocks export), layer id →
   *  the reason. Each such row is tinted red with an error dot, and its
   *  tooltips name the reason. */
  invalid?: ReadonlyMap<string, string>;
  /** Selection mode (touch only): every row tap toggles that row, as a
   *  ⌘/Ctrl-click does. App derives it: it ends when the selection changes
   *  any other way (cleared, a pick on the label, Add layer, Remove), when no
   *  live layer is selected, or when Layers closes. */
  selecting: boolean;
  /** The row menu's Select (touch only): turn selection mode on. */
  onStartSelecting: () => void;
}

/** "Add layer" menu entries — the same icons the rows use for each kind. */
const ADD_LAYER_KINDS: { kind: AddLayerKind; label: string }[] = [
  { kind: "text", label: "Text" },
  { kind: "image", label: "Image" },
  { kind: "mask", label: "Mask" },
  { kind: "barcode", label: "Barcode" },
  { kind: "qr", label: "QR" },
];

/** Every row control keeps a 24px keyboard/pointer target in its fixed column
 *  (44px on a touch screen). */
const control = cn(
  "mx-auto grid size-[24px] touch:size-tap shrink-0 cursor-pointer place-items-center rounded-sm text-sidebar-foreground/70",
  "hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
  "disabled:cursor-not-allowed disabled:opacity-20 [&>svg]:size-3.5",
);

const stop = (e: React.SyntheticEvent) => e.stopPropagation();
/** A row's name button: what a row's keys act on and where its focus rests. */
const NAME_BUTTON = '[data-slot="sidebar-menu-button"]';

function Row({ row, isSelected, multi, atFront, atBack, dragHandlers, dropEdge, lifted, invalid, touch, ...p }: {
  /** On the name button, and on the grip a touch screen shows. */
  dragHandlers: React.HTMLAttributes<HTMLElement>;
  /** Why its filled value is invalid (it blocks export); unset when valid. */
  invalid?: string;
  dropEdge?: "top" | "bottom";
  /** Part of the block an in-flight drag is carrying — every selected row
   *  when a selected row is dragged — shown lifted so the group reads as one. */
  lifted?: boolean;
  row: LayerRow;
  isSelected: boolean;
  /** This row is one of several selected: the menu offers no Rename. */
  multi: boolean;
  /** Ends of the DRAW order, computed by the list over every row (not the
   *  filtered view), so keyboard reordering stops at the owning container’s ends. */
  atFront: boolean;
  atBack: boolean;
  /** A finger is the primary pointer: the menu offers Select. */
  touch: boolean;
} & Pick<LayerListProps,
  "hover" | "onSelect" | "onToggle" | "onRename" | "renameSelected" | "onDuplicate" | "onEditContent" | "onReorder" | "onRemove" | "onReset" | "selecting" | "onStartSelecting">) {
  const { t } = useTranslation();
  const hintId = useId();
  const { layer } = row;
  const { id, name } = layer;
  const hovered = useRowHovered(p.hover, id);
  // A row that unmounts under the pointer (⌘, opens Settings) never sees
  // pointerleave, so it lets go of the hover itself.
  const { hover } = p;
  useEffect(() => () => { if (hover?.get() === id) hover.set(null); }, [hover, id]);
  const Icon = layerIcon(layer);
  // Dimmed end to end when the layer isn't drawing: its own power is off, or
  // the variant that adds it is off.
  const inactive = !rowDraws(row);
  const locked = !!layer.locked;
  const dragHint = t("Drag to reorder · Alt+↑/↓ · {{range}} for a range, {{add}} to add", {
    range: isMacOS() ? "⇧-click" : "Shift-click", add: isMacOS() ? "⌘-click" : "Ctrl-click",
  });
  // What the name button's tooltip says, and what assistive tech reads as its
  // description for an invalid row: the reason, then the hint.
  const hint = invalid ? `${invalid} · ${dragHint}` : dragHint;
  // Page art can't be dragged (hittestLayers skips it), so it offers no lock.
  const page = layer.kind === "image" && (layer.role === "background" || layer.role === "mask");
  const canEditContent = isSelected && !multi && layer.kind !== "image" && !!p.onEditContent;
  let variantTitle = "";
  if (row.variant) {
    let key = row.variant.enabled ? "Added by the {{name}} variant" : "Added by the {{name}} variant (off)";
    if (row.variantOverridden) {
      key = row.variant.enabled ? "Changed by the {{name}} variant" : "Changed by the {{name}} variant (off)";
    }
    variantTitle = t(key, { name: row.variant.name });
  }
  const [renaming, setRenaming] = useState(false);
  const restoreRenameFocus = useRef(false);
  useImperativeHandle(isSelected && !multi ? p.renameSelected : null, () => () => setRenaming(true), []);
  // The menu's Rename opens the rename box in the tap itself (so a phone's
  // keyboard can come up), and tells the closing menu to leave focus there:
  // the row would take focus back and the blur would close the box.
  const renamePicked = useRef(false);
  // Whether the row menu is open; the click a long-press's lift sends
  // arrives then and is dropped.
  const [menuOpen, setMenuOpen] = useState(false);
  // A row selected from the canvas may sit below the fold of a short window.
  const itemRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isSelected) itemRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [isSelected]);
  useLayoutEffect(() => {
    if (!renaming && restoreRenameFocus.current) {
      restoreRenameFocus.current = false;
      itemRef.current?.querySelector<HTMLElement>(NAME_BUTTON)?.focus();
    }
  }, [renaming]);

  const commitRename = (value: string) => {
    const next = value.trim();
    if (next && next !== name) p.onRename(id, next);
    setRenaming(false);
  };

  /** Delete/Backspace on the selected row, then focus to the next unselected
   *  row's name, else this list's Add layer — never dropped to the page. */
  const removeSelected = () => {
    const current = itemRef.current!.querySelector<HTMLElement>(NAME_BUTTON)!;
    const list = current.closest('[data-slot="sidebar-menu"]');
    const buttons = [...(list?.querySelectorAll<HTMLElement>(NAME_BUTTON) ?? [])];
    const at = buttons.indexOf(current);
    const keep = (button: HTMLElement) => button.getAttribute("aria-pressed") !== "true";
    const next = buttons.slice(at + 1).find(keep) ?? buttons.slice(0, at).reverse().find(keep);
    // This list's own Add layer: every workspace tab mounts a LayerList, so
    // a document-wide lookup would find the first (hidden) tab's.
    const addLayer = current.closest('[data-slot="sidebar-group"]')
      ?.querySelector<HTMLElement>("[data-add-layer]");
    p.onRemove(id);
    queueMicrotask(() => {
      if (!current.isConnected) (next ?? addLayer)?.focus();
    });
  };

  // Keys act only on the selected name button, never a nested rename field.
  // Unmodified Enter opens a single nonimage layer's value; the other keys
  // keep their existing selection-wide remove and reorder behavior.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!isSelected || e.target !== e.currentTarget || e.defaultPrevented
      || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && canEditContent && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
      && !e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      p.onEditContent?.(id);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeSelected();
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const delta = e.key === "ArrowUp" ? 1 : -1;
      if (delta === 1 ? !atFront : !atBack) { e.preventDefault(); p.onReorder(id, delta); }
    }
  };

  return (
    <SidebarMenuItem ref={itemRef} data-layer-id={id} data-invalid={invalid ? "" : undefined} className={cn("relative",
      lifted && "opacity-50 ring-1 ring-sidebar-primary/60 rounded-md",
      dropEdge === "top" && "before:absolute before:inset-x-0 before:top-0 before:z-10 before:border-t-2 before:border-sidebar-primary",
      dropEdge === "bottom" && "after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:border-b-2 after:border-sidebar-primary",
    )}>
      {/* The whole row is the select target and carries the hover/selected
          highlight end to end; every control inside stops propagation so
          toggling a switch never changes the selection. Enter selects a
          focused row unless it opens the selected layer's value editor.
          Right-click or a long-press opens the row menu, and the row selects itself as the
          menu opens unless it is already part of the selection. The click a
          long-press's lift sends stops here: it neither selects again nor
          closes the phone's Layers overlay. */}
      <ContextMenu.Root
        onOpenChange={(open) => {
          setMenuOpen(open);
          // iOS sends no contextmenu, so the row selects itself as its menu opens.
          if (open && !isSelected) p.onSelect(id, {});
        }}
      >
        <ContextMenu.Trigger
          onPointerEnter={(e) => {
            if (!e.buttons && e.pointerType !== "touch" && !inactive && !page) p.hover?.set(id);
          }}
          onPointerLeave={() => p.hover?.set(null)}
          onClick={(e) => {
            if (menuOpen) { e.stopPropagation(); return; }
            p.onSelect(id, p.selecting && !e.shiftKey ? { toggle: true } : modsOf(e));
          }}
          className={cn(
            "group/layer flex cursor-pointer items-center gap-0.5 rounded-md pr-1 hover:bg-sidebar-foreground/10 hover:text-sidebar-accent-foreground",
            hovered && !isSelected && "bg-sidebar-foreground/10 text-sidebar-accent-foreground",
            // Selected is a primary tint, not the hover grey: the accent sat at
            // ~1.05:1 on the sidebar, so a selection was invisible once the
            // pointer left it.
            isSelected && "bg-sidebar-primary/15 text-sidebar-accent-foreground hover:bg-sidebar-primary/20",
            // Muted ink, not opacity: row opacity multiplied into every child's
            // own alpha (the badge's /70 composited to ~/35, 2.15:1). Muted is
            // 5.70:1 light / 7.09:1 dark on the sidebar, 4.66 / 6.83 on the
            // hover accent and 4.62 / 5.64 on the selected tint (#440). Listed
            // last so it beats both. The tint holds on hover here: primary/20
            // takes light muted to 4.29:1.
            inactive && "text-muted-foreground hover:text-muted-foreground",
            inactive && isSelected && "hover:bg-sidebar-primary/15",
            // Invalid is the standing sign that export is blocked, so it wins
            // over the muted ink above. destructive-text on the sidebar tint
            // (light / dark): /10 6.22 / 5.01, /15 5.74 / 4.61. /20 is 4.23 in
            // dark, so a selected row keeps /15 (its hover tint) and gains a
            // ring instead, so selection still reads over the red. The ring is
            // the only cue apart from a hovered row, so it stays full strength:
            // 4.08 / 5.03 against the tint, where /60 was 2.30 / 2.74, under
            // the 3:1 non-text minimum (tests/theme-contrast.test.ts).
            invalid && "bg-destructive/10 text-destructive-text hover:bg-destructive/15 hover:text-destructive-text",
            invalid && isSelected && "bg-destructive/15 ring-1 ring-inset ring-sidebar-primary",
          )}
        >
          <SidebarMenuButton
            render={renaming ? <div /> : undefined}
            tabIndex={renaming ? -1 : undefined}
            size="sm"
            isActive={isSelected}
            aria-pressed={renaming ? undefined : isSelected}
            {...(!renaming ? dragHandlers : {})}
            // Rename lives on the button, not the name span: pointerdown's
            // setPointerCapture (the drag) retargets the follow-up dblclick to
            // this capture element, so a span handler never fires (#115).
            onDoubleClick={() => setRenaming(true)}
            onKeyDown={(e) => { dragHandlers.onKeyDown?.(e); if (!e.defaultPrevented) onKeyDown(e); }}
            aria-keyshortcuts={canEditContent ? "Enter Alt+ArrowUp Alt+ArrowDown" : "Alt+ArrowUp Alt+ArrowDown"}
            // The title is a mouse tooltip; for an invalid row aria-describedby
            // takes over as the description, so the hidden element below holds
            // the same text and the drag hint is not lost to the reason.
            aria-describedby={invalid ? hintId : undefined}
            title={hint}
            className={cn(
              // The row paints hover and selection; its keyboard-focused name
              // keeps the sidebar ring. Focus identifies the next target;
              // selection identifies the active row, so they remain distinct.
              "min-w-0 flex-1 touch-none touch:touch-pan-y cursor-pointer text-xs hover:bg-transparent data-active:bg-transparent active:bg-transparent active:cursor-grabbing",
              // The button's own hover/active/selected accent ink would repaint
              // an inactive row's name at full strength; keep it muted (#440).
              inactive && "text-muted-foreground hover:text-muted-foreground active:text-muted-foreground data-active:text-muted-foreground data-open:hover:text-muted-foreground",
              // Likewise the red ink, which beats the muted one.
              invalid && "text-destructive-text hover:text-destructive-text active:text-destructive-text data-active:text-destructive-text data-open:hover:text-destructive-text",
            )}
          >
            <Icon />
            {renaming ? (
              <input
                autoFocus
                data-draft=""
                defaultValue={name}
                aria-label={t("Rename {{name}}", { name })}
                onFocus={(e) => e.currentTarget.select()}
                onClick={stop}
                // The row menu would take focus and commit a half-typed name.
                onContextMenu={stop}
                onBlur={(e) => commitRename(e.target.value)}
                onKeyDown={(e) => {
                  // The row's own shortcuts must not see a typed name.
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    restoreRenameFocus.current = true;
                    if (e.key === "Enter") commitRename(e.currentTarget.value);
                    else setRenaming(false);
                  }
                }}
                className="min-w-0 flex-1 rounded-sm border border-sidebar-border bg-transparent px-1 text-xs outline-none"
              />
            ) : (
              <span className="min-w-0 flex-1 truncate">
                {name}
              </span>
            )}
            {row.variant && (
              <span
                title={variantTitle}
                // /70 on an active row; an inactive row's badge inherits the
                // row's muted ink with no extra alpha, since stacking a fainter
                // colour (or row opacity) under it fell below WCAG AA's 4.5:1
                // (#440). Off is said by the dimmed row and its power-off icon;
                // a struck-through badge read as "deleted".
                className={cn(
                  "shrink-0 rounded-sm border border-sidebar-border px-1 text-[10px] leading-4",
                  !inactive && "text-sidebar-foreground/70",
                )}
              >
                {row.variant.name}
              </span>
            )}
            {invalid && (
              <span role="img" aria-label={t("Invalid value")} title={invalid}
                // In px, not rem: on the 13px root size-1.5 is 4.875px, which
                // snaps to 9 device px on one axis and 10 on the other (an oval).
                // ponytail: 5px is whole at 1x and 2x only; 4px if a 125% or
                // 150% display shows the oval again.
                className="size-[5px] shrink-0 rounded-full bg-destructive" />
            )}
          </SidebarMenuButton>
          {/* Beside the name button, not in it, so the reason and hint describe
              the button without also becoming part of its name. */}
          {invalid && <span id={hintId} className="sr-only">{hint}</span>}

          <div className="flex shrink-0 items-center" onClick={stop}>
            {/* Unlocked desktop rows give the name its full width until
                hover/focus reveals Lock. The eye never moves; a locked row
                keeps its state mark. Touch keeps Lock in the row menu. */}
            {!page && (locked || !touch) && (
              <div className={cn("relative h-[24px] shrink-0 touch:h-tap",
                locked ? "w-[24px] touch:w-tap" : "w-0 group-hover/layer:w-[24px] group-focus-within/layer:w-[24px]")}>
                <button
                  type="button"
                  onClick={() => {
                    // Unlock unmounts this button on touch; always keep focus on the row.
                    itemRef.current?.querySelector<HTMLElement>(NAME_BUTTON)?.focus();
                    p.onToggle(id, "locked", !locked);
                  }}
                  aria-label={t("Lock {{name}}", { name })}
                  aria-pressed={locked}
                  title={locked
                    ? `${t("Unlock on canvas.")} ${t("Locked on canvas: drag, resize and nudge are off. Typed values still apply.")}`
                    : t("Lock")}
                  className={cn(control, "absolute right-0 top-0",
                    locked ? "text-sidebar-foreground"
                      : "pointer-events-none opacity-0 group-hover/layer:pointer-events-auto group-hover/layer:opacity-100 group-focus-within/layer:pointer-events-auto group-focus-within/layer:opacity-100")}
                >
                  {locked ? <Lock /> : <LockOpen />}
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => p.onToggle(id, "enabled", inactive)}
              aria-label={t("{{name}}: enabled", { name })}
              aria-pressed={!inactive}
              data-state={inactive ? "off" : "on"}
              title={inactive
                ? (row.variant && !row.variant.enabled
                  ? t("Show in preview and exports (also enables {{name}})", { name: row.variant.name })
                  : t("Show in preview and exports"))
                : t("Hide from preview and exports")}
              className={cn(control,
                inactive ? "text-muted-foreground hover:text-muted-foreground" : "text-sidebar-foreground")}
            >
              {inactive ? <EyeOff /> : <Eye />}
            </button>
            {/* Touch only: it carries the drag so the name can scroll the
                list; a mouse drags the name. A span, not a button, so a tap
                never focuses it inside its aria-hidden box: the keyboard and
                assistive tech reorder through the menu and Alt+↑/↓.
                A held finger here must not start the trigger's long-press
                (its touchstart; Android's contextmenu), which would open the
                menu under a drag that paused before moving. */}
            <span data-grip aria-hidden
              {...dragHandlers} onTouchStart={stop}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
              className={cn(control, "hidden touch:grid touch-none")}>
              <GripVertical />
            </span>
          </div>
        </ContextMenu.Trigger>
        {/* Wide enough that "Send Backward" and its shortcut share a line.
            finalFocus as a function returns every other close's focus to the
            row's name button, even one that had already moved elsewhere. */}
        <DropdownMenuContent className="min-w-48"
          finalFocus={() => {
            const keepRenameFocus = renamePicked.current;
            renamePicked.current = false;
            if (keepRenameFocus) return false;
            return itemRef.current?.querySelector<HTMLElement>(NAME_BUTTON) ?? false;
          }}>
          {touch && !p.selecting && <DropdownMenuItem onClick={p.onStartSelecting}>{t("Select")}</DropdownMenuItem>}
          {!multi && <DropdownMenuItem onClick={() => { renamePicked.current = true; setRenaming(true); }}>
            {t("Rename")}<DropdownMenuShortcut>{shortcutLabel("⌘R")}</DropdownMenuShortcut>
          </DropdownMenuItem>}
          {!multi && !page && <DropdownMenuItem onClick={() => p.onDuplicate(id)}>
            {t("Duplicate")}<DropdownMenuShortcut>{shortcutLabel("⌘D")}</DropdownMenuShortcut>
          </DropdownMenuItem>}
          <DropdownMenuItem onClick={() => p.onToggle(id, "enabled", inactive)}>
            {inactive ? t("Show") : t("Hide")}<DropdownMenuShortcut>{shortcutLabel("⇧⌘H")}</DropdownMenuShortcut>
          </DropdownMenuItem>
          {!page && <DropdownMenuItem onClick={() => p.onToggle(id, "locked", !locked)}>
            {locked ? t("Unlock") : t("Lock")}<DropdownMenuShortcut>{shortcutLabel("⇧⌘L")}</DropdownMenuShortcut>
          </DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={atFront} onClick={() => p.onReorder(id, 1)}>
            {t("Bring Forward")}<DropdownMenuShortcut>{shortcutLabel("⌥↑")}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={atBack} onClick={() => p.onReorder(id, -1)}>
            {t("Send Backward")}<DropdownMenuShortcut>{shortcutLabel("⌥↓")}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* ponytail: enabled by the clicked row's own override; a selection
              whose other rows hold one resets through one of those rows. */}
          <DropdownMenuItem disabled={!row.overridden} onClick={() => p.onReset(id)}>{t("Reset to Master")}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={removeSelected}>
            {t("Remove")}<DropdownMenuShortcut>⌫</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </ContextMenu.Root>
    </SidebarMenuItem>
  );
}

const LABEL_OWNER = Symbol("label");
type LayerOwner = string | typeof LABEL_OWNER | undefined;

/** Label-only layers form their own reorder group, apart from master rows
 *  and the layers each variant adds. A variant override is not ownership. */
function ownerOf(row: LayerRow): LayerOwner {
  if (row.labelOnly) return LABEL_OWNER;
  return row.variant && !row.variantOverridden ? row.variant.id : undefined;
}

function LayerListView(props: LayerListProps): React.JSX.Element {
  const { t } = useTranslation();
  const { rows, selected, onReorder } = props;
  const touch = useMedia(COARSE);
  const [announcement, setAnnouncement] = useState("");
  // A live region speaks only when its text changes, so a repeat of the same
  // text toggles a trailing no-break space to be announced again.
  const announce = useCallback((text: string) =>
    setAnnouncement((prev) => prev === text ? text + "\u00a0" : text), []);
  const reorder = useCallback((id: string, delta: number) => {
    onReorder(id, delta);
    const name = rows.find((r) => r.layer.id === id)?.layer.name ?? t("Layer");
    announce(delta > 0 ? t("{{name}} moved forward.", { name }) : t("{{name}} moved backward.", { name }));
  }, [onReorder, rows, t, announce]);
  const startSelecting = () => {
    props.onStartSelecting();
    announce(t("Selecting layers. Tap a layer to add or remove it."));
  };
  // The mode ends outside the list (App derives it), so its end is heard
  // here, as the prop turns off.
  const [wasSelecting, setWasSelecting] = useState(props.selecting);
  if (wasSelecting !== props.selecting) {
    setWasSelecting(props.selecting);
    if (!props.selecting) announce(t("Selection finished."));
  }
  // Rows grouped by owning container (master, label, or the adding
  // variant), in VISIBLE order (front first): a layer only reorders among its
  // peers. Computed once per rows change; the drag and the ⌥↑/⌥↓ ends read it.
  // `variant` alone is not ownership: layerRows also sets it on a master
  // layer an enabled variant overrides (with `variantOverridden`), and such a
  // layer still lives — and moves — in master.layers.
  const peersOf = useMemo(() => {
    const groups = new Map<LayerOwner, LayerRow[]>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const g = groups.get(ownerOf(r)) ?? [];
      groups.set(ownerOf(r), g);
      g.push(r);
    }
    return (row: LayerRow) => groups.get(ownerOf(row))!;
  }, [rows]);
  const drag = useRef<{
    id: string; x: number; y: number; active: boolean; peers: LayerRow[]; from: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const [drop, setDrop] = useState<{ id: string; edge: "top" | "bottom"; delta: number } | null>(null);
  const dropRef = useRef<typeof drop>(null);
  // The id whose drag has crossed the threshold, for the lifted-row look.
  const [dragging, setDragging] = useState<string | null>(null);
  const clearDrag = () => { drag.current = null; dropRef.current = null; setDrop(null); setDragging(null); };
  // The block that drag carries — the same rule the reorder itself applies.
  const liftedIds = useMemo(
    () => (dragging ? new Set(gestureIds(selected, dragging)) : null), [selected, dragging]);
  // Built once per rows/onReorder change (not per render): the handlers only
  // touch refs and setDrop, so a keystroke elsewhere re-uses the same objects.
  const dragHandlers = useMemo(() => {
    const build = (row: LayerRow): React.HTMLAttributes<HTMLElement> => ({
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      // Cleared on every press, before the touch return below: a finger's
      // grip drag ends with no click to consume it, and the next tap on a
      // row must not be the one ignored.
      suppressClick.current = false;
      // On touch only the grip drags, so a finger on the name scrolls the list.
      if (touch && e.pointerType === "touch" && !e.currentTarget.hasAttribute("data-grip")) return;
      const peers = peersOf(row);
      drag.current = {
        id: row.layer.id, x: e.clientX, y: e.clientY, active: false,
        peers, from: peers.indexOf(row),
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e) => {
      const source = drag.current;
      if (!source) return;
      if (!source.active && Math.hypot(e.clientX - source.x, e.clientY - source.y) < 5) return;
      if (!source.active) setDragging(source.id);
      source.active = true;
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-layer-id]");
      const target = rows.find((r) => r.layer.id === el?.dataset.layerId);
      let next: typeof drop = null;
      // Variant-added layers retain their owning variant; hidden rows keep their order.
      if (target && el && ownerOf(target) === ownerOf(row) && target.layer.id !== source.id) {
        const { peers, from } = source;
        const to = peers.indexOf(target);
        const box = el.getBoundingClientRect();
        const before = e.clientY < box.top + box.height / 2;
        const insertion = to + (before ? 0 : 1);
        const delta = from - (insertion - (from < insertion ? 1 : 0));
        if (delta) next = { id: target.layer.id, edge: before ? "top" : "bottom", delta };
      }
      const previous = dropRef.current;
      if (previous?.id !== next?.id || previous?.edge !== next?.edge || previous?.delta !== next?.delta) {
        dropRef.current = next;
        setDrop(next);
      }
    },
    onPointerUp: () => {
      if (drag.current?.active) {
        suppressClick.current = true;
        if (dropRef.current) reorder(drag.current.id, dropRef.current.delta);
      }
      clearDrag();
    },
    onKeyDown: (e) => {
      if (e.key === "Escape" && drag.current) {
        e.preventDefault(); suppressClick.current = true; clearDrag();
      }
    },
    onPointerCancel: clearDrag,
    onLostPointerCapture: clearDrag,
    onClickCapture: (e) => {
      if (suppressClick.current && e.detail > 0) { e.preventDefault(); e.stopPropagation(); }
      suppressClick.current = false;
    },
    });
    const byId = new Map(rows.map((r) => [r.layer.id, build(r)]));
    return (row: LayerRow) => byId.get(row.layer.id)!;
  }, [rows, peersOf, reorder, touch]);
  const shown = rows.slice().reverse();
  return (
    <SidebarGroup>
      <span role="status" aria-live="polite" className="sr-only">{announcement}</span>
      {/* Title, then Add layer. Variants used to sit here as toggle chips;
          they live in the master Select now, which names the version the
          canvas is drawing. */}
      <SidebarGroupLabel className="gap-1.5 touch:h-auto">
        <span className="flex-1">{t("Layers")}</span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                data-add-layer aria-label={t("Add layer")}
                className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs touch:min-h-tap text-primary-text hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                <Plus className="size-3" /> {t("Add layer")}
              </button>
            }
          />
          <DropdownMenuContent align="end" finalFocus={props.addFocus}>
            <DropdownMenuGroup>
              {ADD_LAYER_KINDS.map(({ kind, label }) => {
                const Icon = kind === "mask" ? PlateStack : KIND_ICONS[kind];
                return (
                  <DropdownMenuItem key={kind} onClick={() => props.onAdd(kind)}>
                    <Icon /> {t(label)}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarGroupLabel>

      <SidebarGroupContent>
        <SidebarMenu>
          {shown.map((row) => (
            <Row
              key={row.layer.id}
              row={row}
              hover={props.hover}
              isSelected={selected.includes(row.layer.id)}
              multi={selected.length > 1 && selected.includes(row.layer.id)}
              atFront={peersOf(row)[0] === row}
              atBack={peersOf(row).at(-1) === row}
              dragHandlers={dragHandlers(row)}
              dropEdge={drop?.id === row.layer.id ? drop.edge : undefined}
              lifted={liftedIds?.has(row.layer.id)}
              invalid={props.invalid?.get(row.layer.id)}
              onSelect={props.onSelect}
              onToggle={props.onToggle}
              onRename={props.onRename}
              renameSelected={props.renameSelected}
              onDuplicate={props.onDuplicate}
              onEditContent={props.onEditContent}
              onReorder={reorder}
              onRemove={props.onRemove}
              onReset={props.onReset}
              touch={touch}
              selecting={props.selecting}
              onStartSelecting={startSelecting}
            />
          ))}
        </SidebarMenu>
        {shown.length === 0 && (
          <p className="mx-2 my-1 rounded-lg border border-dashed px-3 py-5 text-center text-xs text-muted-foreground">
            {t("No layers.")} {t("Choose Add layer to get started.")}
          </p>
        )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** The rows as the list draws them: name, icon, eye, lock, chips and what
 *  the row menu enables, in order. layerRows re-resolves every layer on each
 *  edit, so a keystroke, a drag or a scrub hands the list all-new row objects
 *  whose only change is content or geometry it never shows. Everything the
 *  list reads off a row belongs here, or it goes stale until something listed
 *  changes. */
function sameRows(before: LayerRow[], after: LayerRow[]) {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i], b = after[i];
    if (a === b) continue;
    const left = a.layer, right = b.layer;
    if (left.id !== right.id || left.name !== right.name || left.kind !== right.kind
      || left.enabled !== right.enabled || left.locked !== right.locked
      || (left.kind === "image" && right.kind === "image" && left.role !== right.role)
      || a.variant?.id !== b.variant?.id || a.variant?.name !== b.variant?.name
      || a.variant?.enabled !== b.variant?.enabled || !!a.variantOverridden !== !!b.variantOverridden
      || a.overridden !== b.overridden || a.labelOnly !== b.labelOnly) return false;
  }
  return true;
}

/** Re-renders only when something it draws changes, so typing in the
 *  inspector (#605) and moving a layer (#716) skip it. Callers pass stable
 *  callbacks: one that is new every render re-renders the list as before. */
export const LayerList = memo(LayerListView, (a, b) => {
  const keys = Object.keys(a) as (keyof LayerListProps)[];
  return keys.length === Object.keys(b).length && keys.every((k) => {
    if (a[k] === b[k]) return true;
    if (k === "rows") return sameRows(a.rows, b.rows);
    if (k === "invalid") {
      if (a.invalid?.size !== b.invalid?.size) return false;
      if (a.invalid) for (const [id, warning] of a.invalid) if (b.invalid?.get(id) !== warning) return false;
      return true;
    }
    return false;
  });
});
