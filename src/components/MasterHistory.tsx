import { ArrowLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getLanguage, useTranslation } from "@/i18n";
import { cn, errMsg } from "@/lib/utils";
import { clearMasterHistory, masterHistory, readRevision, type RevisionEntry } from "@/masterHistory";
import { duplicateLibraryMaster, readHistoryTarget, restoreLibraryRevision } from "@/masterLibraryFiles";
import type { ResolvedMaster } from "@/masters";
import type { MasterRevision } from "@/masterUpdates";
import { affectedLabels } from "@/model/masterImpact";
import { ImpactPanel, useImpactLabels } from "./MasterImpactPanel";
import { MasterComparison, MasterPreview } from "./MasterPreview";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

interface HistoryProps {
  id: string;
  name: string;
  path?: string;
  handle?: FileSystemFileHandle;
  active?: boolean;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onRestore: (revision: MasterRevision) => void;
  onCopy: (copy: ResolvedMaster) => void;
}

type Current = Awaited<ReturnType<typeof readHistoryTarget>>;

/** A revision can change only a variant, or add/remove one entirely. Compare
 * the same variant ID on both sides and identify a missing side as the base. */
function RevisionPreview({ before, after, onReady }: {
  before: Current; after: ResolvedMaster; onReady: (ready: boolean) => void;
}) {
  const { t } = useTranslation();
  const [variant, setVariant] = useState("");
  const variants = new Map([...(before?.master.variants ?? []), ...after.master.variants].map((item) => [item.id, item.name]));
  const label = useMemo(() => ({
    formatVersion: 3 as const, masterId: after.master.id, values: {}, enabledVariants: [variant],
  }), [variant, after.master.id]);
  const snapshot = ({ master, assets }: ResolvedMaster) => ({
    master, assets, label: variant && master.variants.some((item) => item.id === variant) ? label : undefined,
  });
  const left = before && snapshot(before);
  const right = snapshot(after);
  return <>
    {variants.size > 0 && <Select value={variant} onValueChange={(value) => setVariant(value ?? "")}>
      <SelectTrigger size="sm" className="w-full min-w-0 sm:max-w-sm" aria-label={t("Preview document")}>
        <SelectValue>{variants.get(variant) ?? t("Base master")}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false}>
        <SelectGroup>
          <SelectItem value="">{t("Base master")}</SelectItem>
          {[...variants].map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>}
    {left && variant && (!left.label || !right.label) && <p className="text-sm text-muted-foreground">
      {left.label ? t("After") : t("Before")}: {t("Base master")}
    </p>}
    {left ? <MasterComparison before={left} after={right} onReady={onReady} inlineInspect />
      : <MasterPreview {...right} alt={t("Saved revision")} className="max-h-72 w-full object-contain" />}
  </>;
}

export function MasterHistory({ id, name, path, handle, active = true, onClose, onBusyChange, onRestore, onCopy }: HistoryProps) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<RevisionEntry[]>();
  const [current, setCurrent] = useState<Current>(null);
  const [selected, setSelected] = useState<RevisionEntry>();
  const [preview, setPreview] = useState<ResolvedMaster>();
  const [error, setError] = useState("");
  const [targetError, setTargetError] = useState("");
  const [confirm, setConfirm] = useState<"restore" | "clear" | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [ready, setReady] = useState(false);
  const section = useRef<HTMLElement>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const previousConfirm = useRef(confirm);
  useEffect(() => {
    if (active) section.current?.focus();
    else setConfirm(null);
  }, [active]);
  useEffect(() => {
    const previous = previousConfirm.current;
    previousConfirm.current = confirm;
    if (!active) return;
    if (confirm) cancelConfirmation.current?.focus();
    else if (previous) (previous === "restore" ? restoreButton : clearButton).current?.focus();
  }, [active, confirm]);
  const comparisonSection = useRef<HTMLDivElement>(null);
  const impactSection = useRef<HTMLDivElement>(null);
  const { known, checking, unavailable } = useImpactLabels(current ? id : undefined);
  const affected = useMemo(() => {
    if (!current || !preview) return null;
    try { return affectedLabels(current.master, preview.master, known, current.assets, preview.assets); }
    catch { return null; } // A broken recent label is not a safe estimate.
  }, [current, preview, known]);

  useEffect(() => {
    let cancelled = false;
    void masterHistory(id).then(async (rows) => {
      if (cancelled) return;
      if (rows.length) {
        const bound = path ? { path } : handle ? { handle } : undefined;
        try {
          const target = await readHistoryTarget(id, bound);
          if (!cancelled) setCurrent(target);
        } catch (err) {
          if (!cancelled) setTargetError(errMsg(err));
        }
      }
      if (!cancelled) { setEntries(rows); setSelected(rows[0]); }
    }, (err) => { if (!cancelled) setError(errMsg(err)); });
    return () => { cancelled = true; };
  }, [id, path, handle]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    void readRevision(selected).then(({ master, assets }) => {
      if (!cancelled) setPreview({ master, assets });
    }, (err) => { if (!cancelled) setError(errMsg(err)); });
    return () => { cancelled = true; };
  }, [selected]);

  async function write(action: "copy" | "restore" | "clear") {
    if (writing.current) return;
    writing.current = true;
    onBusyChange(true);
    setBusy(true);
    setError("");
    try {
      if (action === "clear") {
        await clearMasterHistory(id);
        setEntries([]);
        setSelected(undefined);
        setPreview(undefined);
        setCurrent(null);
        setReady(false);
      } else if (action === "copy" && preview) {
        const copy = await duplicateLibraryMaster(preview);
        if (!copy) return;
        onCopy(copy);
      } else if (action === "restore" && current && selected && ready) {
        onRestore(await restoreLibraryRevision(current, selected));
      }
      onClose();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      writing.current = false;
      onBusyChange(false);
      setConfirm(null);
      setBusy(false);
    }
  }

  function selectRevision(row: RevisionEntry | undefined) {
    if (!row || row === selected) return;
    setReady(false);
    setError("");
    setPreview(undefined);
    setSelected(row);
  }

  const selectedIndex = entries?.findIndex((entry) => entry.key === selected?.key) ?? -1;
  const date = (entry: RevisionEntry) => new Date(entry.date).toLocaleString(getLanguage());
  const destination = current?.target && "path" in current.target ? current.target.path : current?.name;
  const replaceMessage = current?.target
    ? t("Replace {{file}} with this revision? Its current contents will be kept in history. Open labels keep their edits until you apply the update.", { file: destination })
    : t("Restore this revision in the browser library and download {{file}}? No file on disk will be replaced.", { file: destination });
  return <section ref={section} hidden={!active} tabIndex={-1} aria-label={t("Revision history")}
    className={cn("min-h-0 flex-1 flex-col gap-4 outline-offset-2", active ? "flex" : "hidden")}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}><ArrowLeft data-icon="inline-start" />{t("Back to master details")}</Button>
          <p className="min-w-0 truncate text-sm font-medium" title={name}>{name}</p>
        </div>
        <p className="text-sm text-muted-foreground">{t("Previous saves on this device only. Up to 10 per master, 64 in total or 256 MiB. Keep your own backups.")}</p>
        {entries && selected && <Select value={selected.key} disabled={busy || !!confirm} onValueChange={(key) => selectRevision(entries.find((item) => item.key === key))}>
          <SelectTrigger className="w-full min-w-0" aria-label={t("Saved revision")}>
            <SelectValue>{date(selected)} · {selected.name}</SelectValue>
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false}>
            <SelectGroup>{entries.map((entry) => <SelectItem key={entry.key} value={entry.key}>
              {date(entry)} · {entry.name} · {Math.ceil(entry.size / 1024)} KiB
            </SelectItem>)}</SelectGroup>
          </SelectContent>
        </Select>}
        {entries && selected && <nav aria-label={t("Saved revision")} className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy || !!confirm || selectedIndex <= 0}
            onClick={() => selectRevision(entries[selectedIndex - 1])}>{t("Newer revision")}</Button>
          <span role="status" className="text-xs text-muted-foreground">{t("Revision {{number}} of {{total}}", { number: selectedIndex + 1, total: entries.length })}</span>
          <Button size="sm" variant="outline" disabled={busy || !!confirm || selectedIndex >= entries.length - 1}
            onClick={() => selectRevision(entries[selectedIndex + 1])}>{t("Older revision")}</Button>
        </nav>}
        {selected && <nav aria-label={t("Review sections")} className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!preview} onClick={() => comparisonSection.current?.focus()}>{t("Visual comparison")}</Button>
          {current && <Button size="sm" variant="outline" disabled={!preview} onClick={() => impactSection.current?.focus()}>{t("Affected existing labels")}</Button>}
        </nav>}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
      {!entries && !error && <p role="status">{t("Loading preview…")}</p>}
      {entries?.length === 0 && <p role="status">{t("No previous saves on this device.")}</p>}
      {entries && selected && <>
        {targetError && <Alert variant="destructive"><AlertDescription>{targetError}</AlertDescription></Alert>}
        {!preview && !error && <p role="status">{t("Loading preview…")}</p>}
        {preview && <>
          {current ? <p className="text-sm wrap-anywhere">{current.target
            ? t("Before: {{file}} on disk. After: the selected revision.", { file: destination })
            : t("Before: the browser library copy. After: the selected revision.")}</p>
            : <p className="text-sm text-muted-foreground">{t("No writable original is connected. Locate the file to restore in place, or save an independent copy.")}</p>}
          <div ref={comparisonSection} tabIndex={-1} role="region" aria-label={t("Visual comparison")} className="flex min-w-0 flex-col gap-3 rounded-lg border p-3 outline-offset-2">
            <h3 className="text-sm font-medium">{t("Visual comparison")}</h3>
            <RevisionPreview key={selected.key} before={current} after={preview} onReady={setReady} />
          </div>
          {current && <div ref={impactSection} tabIndex={-1} role="region" aria-label={t("Affected existing labels")} className="rounded-lg outline-offset-2">
            <ImpactPanel checking={checking} unavailable={unavailable} affected={affected} />
          </div>}
        </>}
      </>}
      </div>
      </div>
      <div className="flex max-h-[40dvh] shrink-0 flex-wrap items-center justify-end gap-2 overflow-y-auto">
        {error && <Alert variant="destructive" className="max-h-24 overflow-y-auto"><AlertDescription>{error}</AlertDescription></Alert>}
        {confirm && <p role="alert" className="w-full text-sm wrap-anywhere">{confirm === "clear"
          ? t("Delete all local revisions of this master? The current file stays on disk. This cannot be undone.")
          : replaceMessage}</p>}
        {confirm ? <>
          <Button ref={cancelConfirmation} variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t("Cancel")}</Button>
          <Button variant="destructive" disabled={busy || (confirm === "restore" && (!ready || checking))} onClick={() => void write(confirm)}>
            {busy ? t("Working…") : confirm === "clear" ? t("Delete revisions") : t("Replace master")}
          </Button>
        </> : <>
          {selected && <Button ref={clearButton} variant="ghost" disabled={busy} onClick={() => setConfirm("clear")}>{t("Clear history…")}</Button>}
          {preview && <Button variant="outline" disabled={busy} onClick={() => void write("copy")}>{t("Save independent copy…")}</Button>}
          {current && <Button ref={restoreButton} disabled={busy || !ready || checking} onClick={() => setConfirm("restore")}>{t("Restore revision…")}</Button>}
        </>}
      </div>
  </section>;
}
