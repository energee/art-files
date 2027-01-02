// The picker switches the working master or variant. File and variant edits
// live in a separate menu: navigating a list of versions cannot delete one.
// Library switches and variant deletions are undoable. Library management,
// including removal and its Undo, stays in Master Library.
import { CornerDownRight, Ellipsis, FilePlus, FolderOpen, Library, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { t, useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { shortcutLabel } from "@/keys";
import type { Master } from "@/model/layers";
import type { MasterIndexEntry, ResolvedMaster } from "@/masters";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { errMsg, shortDate } from "@/lib/utils";
import { recentTitles } from "@/recent";
const VERSION = "__version:";

/** One dropdown row — just enough to render and pick. The full Master is
 *  resolved lazily (see `resolve`), only once something is actually picked,
 *  so opening the menu never has to read every file the library index
 *  knows about. */
export type LibraryEntry = { name: string; inLibrary?: boolean; builtIn?: boolean }
  // The index row's file path and lastSeen, for the detail line. `builtIn`
  // marks the shipped master, which may have no file behind it.
  & Partial<Pick<MasterIndexEntry, "path" | "lastSeen">>;

/** Each row's second line, by id: "brewery.master · Used Oct 11, 2026", only
 *  for masters whose name another row shares — a unique name needs no
 *  second line (""). The file name gains its folder when two rows share one
 *  (recentTitles). No path reads "Built in" for the shipped master and
 *  "No file" for any other. */
export function entryDetails(entries: [string, LibraryEntry][]): Record<string, string> {
  const withPath = entries.filter(([, e]) => e.path);
  const titles = recentTitles(withPath.map(([, e]) => e.path!));
  const file = new Map(withPath.map(([id], i) => [id, titles[i]]));
  const named = new Map<string, number>();
  for (const [, e] of entries) named.set(e.name, (named.get(e.name) ?? 0) + 1);
  return Object.fromEntries(entries.map(([id, e]) => {
    if (named.get(e.name) === 1) return [id, ""];
    const name = file.get(id) ?? (e.builtIn ? t("Built in") : t("No file"));
    const used = e.lastSeen ? shortDate(e.lastSeen) : "";
    return [id, used ? `${name} · ${t("Used {{date}}", { date: used })}` : name];
  }));
}

/** Name over its detail line, for a master row. The sr-only comma keeps a
 *  screen reader from running the two together. */
function MasterRow({ name, detail }: { name: string; detail: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate">{name}{detail && <span className="sr-only">, </span>}</span>
      {detail && <span className="truncate text-[11px] text-muted-foreground">{detail}</span>}
    </span>
  );
}

export function MasterPicker(props: {
  /** The master currently bound to this document. */
  master: Master;
  /** Library listing: every master this machine knows about, id -> name,
   *  file path and lastSeen (masters.ts's masterIndex() plus the shipped
   *  master), for the rows and their detail lines. */
  library: Record<string, LibraryEntry>;
  /** Resolves a library id to its Master (masters.ts's resolveMasterById) —
   *  async, since a library master may live on disk. Null means it could not
   *  be read (moved, deleted, or corrupt); a row whose file is gone with no
   *  remembered copy is dropped from the library then (#428). Called with
   *  the id alone: a
   *  picker-driven resolve always has the index's own remembered path to
   *  fall back on, unlike resolveMasterById's optional second `hint`
   *  argument, which exists for a DIFFERENT caller — openProject, resolving
   *  a `.label`'s masterHint, the exact file that label was saved against,
   *  before the index's path for that id (#405). */
  resolve: (id: string) => Promise<ResolvedMaster | null>;
  /** Propose a switch against the live label. The editor owns displacement
   * review, undo and adoption of the assets resolved here. */
  onMaster: (target: ResolvedMaster) => void | Promise<void>;
  /** The variant being edited, or null for the base master. */
  version: string | null;
  /** Switch the working version. Null is the base master. */
  onVersion: (id: string | null) => void;
  /** New Variant adds an empty variant to this master, switches it
   *  on for this label, and returns its id so the inline name field can open
   *  on it — the one moment a fresh variant is worth naming. */
  onNewVariant: () => string;
  /** Commits the inline rename of a variant (trimmed, non-empty). */
  onRenameVersion: (id: string, name: string) => void;
  /** Deletes a variant from the master. Undoable, so no confirm. */
  onRemoveVersion: (id: string) => void;
  /** Run the existing File commands, including draft commit and save review. */
  onOpenMaster: () => void;
  onEditMaster: () => void;
  canEdit: boolean;
  onLibrary: () => void;
  onSaveMaster: () => void;
  onSaveMasterAs: () => void;
  canSave: boolean;
  canSaveAs: boolean;
  /** The save button's text — File → Save Master…'s own title ("Save
   *  Master…", or "Save Variant…" on a variant), so the two always match. */
  saveLabel: string;
  /** Whether the master itself changed (App's templateMoved). Label
   *  overrides alone don't show the button: they are this beer's, ⌘S saves
   *  them, and File → Save Master… still offers to promote them. */
  templateMoved: boolean;
}): React.JSX.Element {
  const { t: translate } = useTranslation();
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [unopenedMaster, setUnopenedMaster] = useState<string | null>(null);
  /** onMaster is running (index write, asset decode): a second pick in that
   *  window would rebind the label twice, so the Select is disabled. */
  const busy = resolvingId !== null;
  /** The last variant deleted here, named in the status line with its ⌘Z
   *  until the menu is used again. `after` is the master the delete produced
   *  (the first one seen without the variant); the note shows only while that
   *  very master is current, so an undo, a later master edit or an Open —
   *  which resets the history, so ⌘Z could no longer bring it back — all
   *  retire it. A redo returns the same object and shows it again. */
  const [deleted, setDeleted] = useState<{ id: string; name: string; after?: Master } | null>(null);
  // State adjusted during render, React's pattern for reacting to a prop.
  if (deleted && !deleted.after && !props.master.variants.some((v) => v.id === deleted.id))
    setDeleted({ ...deleted, after: props.master });
  /** The variant whose name is being edited inline, or null. */
  const [naming, setNaming] = useState<string | null>(null);

  // Clear feedback when the operator opens a menu, not on value change.
  // Removing the selected variant can make Select report its fallback value
  // while reconciling its items. That's not another user action.
  const onMenuOpen = (open: boolean) => {
    if (!open) return;
    setError("");
    setUnopenedMaster(null);
    setDeleted(null);
  };

  /** This picker's trigger. Not getElementById: every open tab keeps its
   *  editor mounted, so the page holds one #master-picker per tab. */
  const triggerRef = useRef<HTMLButtonElement>(null);

  /** Carry the actual source path through review, not a second index lookup. */
  const pickEntry = async (id: string) => {
    if (id === props.master.id) return;
    setResolvingId(id);
    try {
      const r = await props.resolve(id);
      if (!r) { setUnopenedMaster(props.library[id]?.name ?? id); return; }
      await props.onMaster(r);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setResolvingId(null);
    }
  };

  /** The working version, narrowed once so the variant verbs below need no
   *  non-null assertion in their handlers. */
  const version = props.version;
  const selectedId = version === null ? props.master.id : VERSION + version;
  /** "Brewery" on the base version, "Brewery / Collab" while editing one. */
  const versionName = props.master.variants.find((v) => v.id === version)?.name;
  const editing = versionName ? `${props.master.name} / ${versionName}` : props.master.name;
  // Don't let the closing menu take focus away from the inline name field.
  const nameField = useRef<HTMLInputElement>(null);
  /** Every OTHER master in the library — this one already heads the menu. */
  const others = Object.entries(props.library).filter(([id]) => id !== props.master.id);
  const details = entryDetails([
    [props.master.id, { ...props.library[props.master.id], name: props.master.name }], ...others,
  ]);

  /** Enter or blur on the name field: a trimmed non-empty change lands, an
   *  empty or unchanged one just closes — no undo step, nothing unsaved; the
   *  auto "Variant N" name stands. `id` comes from the render that opened the
   *  field, so there is no null case. */
  const commitName = (id: string, value: string) => {
    const next = value.trim();
    if (next && next !== props.master.variants.find((v) => v.id === id)?.name) props.onRenameVersion(id, next);
    setNaming(null);
  };

  return (
    // Overlay title bar: top padding 4px so the select centres on the tab
    // strip beside it (36px tall; this row is a 28px select + padding).
    <div className="px-2 py-2 titlebar:pt-1">
      <div className="flex items-center gap-1.5">
      <Select
        value={selectedId}
        disabled={busy}
        onOpenChange={onMenuOpen}
        onValueChange={(id) => {
          if (!id || id === selectedId) return;
          if (id.startsWith(VERSION)) { props.onVersion(id.slice(VERSION.length)); return; }
          // The current master's own row means "the base version", not a
          // rebind onto itself.
          if (id === props.master.id) { props.onVersion(null); return; }
          void pickEntry(id);
        }}>
        <SelectTrigger ref={triggerRef} id="master-picker" aria-label={translate("Master")} title={editing} size="sm" className="min-w-0 flex-1">
          {!versionName && <span className="text-muted-foreground">{translate("Master:")}</span>}
          <SelectValue className="min-w-0">
            <span className="truncate">{props.master.name}</span>
            {versionName && <>
              <span className="text-muted-foreground">/</span>
              <span className="max-w-[65%] shrink-0 truncate font-medium">{versionName}</span>
            </>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false} className="min-w-[min(17rem,calc(100vw-1rem))]">
          <SelectGroup>
            <SelectItem value={props.master.id} label={props.master.name}>
              <MasterRow name={props.master.name} detail={details[props.master.id]} />
            </SelectItem>
            {props.master.variants.map((v) => (
              // The icon, not an indent, says "a version OF the row above".
              <SelectItem key={v.id} value={VERSION + v.id}>
                <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{v.name}</span>
              </SelectItem>
            ))}
          </SelectGroup>
          {others.length > 0 && (<>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>{translate("Other masters")}</SelectLabel>
              {others.map(([id, entry]) => (
                <SelectItem key={id} value={id} label={entry.name}>
                  <MasterRow name={entry.name} detail={details[id]} />
                </SelectItem>
              ))}
            </SelectGroup>
          </>)}
        </SelectContent>
      </Select>
      {naming === null && props.templateMoved && (
        <Button type="button" id="variant-save" size="icon-sm" variant="attention"
          disabled={busy || !props.canSave} title={props.saveLabel} onClick={props.onSaveMaster}>
          <Save aria-hidden /><span className="sr-only">{props.saveLabel}</span>
        </Button>
      )}
      <DropdownMenu onOpenChange={onMenuOpen}>
        <DropdownMenuTrigger disabled={busy} render={
          <Button variant="ghost" size="icon-sm" aria-label={translate("Master actions")} title={translate("Master actions")} />
        }>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max min-w-52 max-w-[calc(100vw-1rem)]"
          finalFocus={() => nameField.current ?? true}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="max-w-64 truncate" title={editing}>{editing}</DropdownMenuLabel>
            <DropdownMenuItem onClick={props.onOpenMaster}><FolderOpen />{translate("Open Master…")}</DropdownMenuItem>
            <DropdownMenuItem onClick={props.onEditMaster} disabled={!props.canEdit}><Pencil />{translate("Edit Master…")}</DropdownMenuItem>
            <DropdownMenuItem onClick={props.onLibrary}><Library />{translate("Master Library…")}</DropdownMenuItem>
            <DropdownMenuItem variant="attention" disabled={!props.canSave} onClick={props.onSaveMaster}>
              <Save />{props.saveLabel}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!props.canSaveAs} onClick={props.onSaveMasterAs}><FilePlus />{translate("Save Master As…")}</DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel className="max-w-64 whitespace-normal">{translate("Variants belong to the shared master, not just this label.")}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => setNaming(props.onNewVariant())}>
              <Plus />{translate("New Variant")}
            </DropdownMenuItem>
            {version !== null && <>
              <DropdownMenuItem onClick={() => setNaming(version)}>
                <Pencil />{translate("Rename Variant…")}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => {
                setDeleted({ id: version, name: versionName ?? version });
                props.onRemoveVersion(version);
              }}>
                <Trash2 />{translate("Delete Variant")}
              </DropdownMenuItem>
            </>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      </div>
      {naming !== null && (
        <input
          ref={nameField}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          data-draft=""
          aria-label={translate("Variant name")}
          className="mt-1 w-full rounded-sm border border-sidebar-border bg-transparent px-2 py-1 text-xs"
          defaultValue={props.master.variants.find((v) => v.id === naming)?.name ?? ""}
          onBlur={(e) => commitName(naming, e.target.value)}
          onKeyDown={(e) => {
            // Keystrokes here are the field's alone — the sidebar's own
            // shortcuts must not see them.
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
              triggerRef.current?.focus();
            }
            if (e.key === "Escape") {
              e.currentTarget.value = e.currentTarget.defaultValue;
              setNaming(null);
              triggerRef.current?.focus();
            }
          }}
        />
      )}
      {resolvingId && <p role="status" className="mt-1 text-xs text-muted-foreground">{translate("Opening master…")}</p>}
      {/* Always mounted: screen readers announce a change inside a live
          region that already exists, not one inserted with its text. */}
      <div role="status">
        {deleted?.after === props.master && (
          <p id="master-picker-deleted" className="mt-1 px-1 text-[11px] text-muted-foreground">
            {translate("Deleted “{{name}}”. {{shortcut}} brings it back.", { name: deleted.name, shortcut: shortcutLabel("⌘Z") })}
          </p>
        )}
        {(error || unopenedMaster) && (
          <p id="master-picker-error" className="mt-1 px-1 text-[11px] text-destructive-text">
            {error || translate('Could not open master "{{name}}".', { name: unopenedMaster })}
          </p>
        )}
      </div>
    </div>
  );
}
