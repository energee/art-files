import { useEffect, useRef, useState } from "react";
import { buildBatchArchive, type BatchDocument, type BatchExportJob, type BatchLabel, type BatchProgress, type BatchResult } from "@/batchExport";
import { chooseBatchFolder, readBatchFolder, type BatchFolder } from "@/batchFolder";
import { saveBytes } from "@/assets/io";
import { exportBegan, exportEnded } from "@/exportsRunning";
import { saveThrough } from "@/files";
import { useCachedT } from "@/i18n";
import { baseName, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { revealAction } from "@/reveal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Props = { documents: readonly BatchDocument[]; pair: boolean; onClose: () => void };
type Phase = "select" | "loading" | "checking" | "review" | "running" | "results";

/** Workspace-level review: all documents are inspected in place, including
 * hidden tabs whose previews and decoded bitmaps have already been evicted. */
export function BatchExportDialog({ documents, pair, onClose }: Props) {
  const t = useCachedT();
  const [selected, setSelected] = useState(() => new Set(documents.map(document => document.id)));
  const [phase, setPhase] = useState<Phase>("select");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const previousPhase = useRef(phase);
  useEffect(() => {
    if (previousPhase.current === phase) return;
    previousPhase.current = phase;
    titleRef.current?.focus();
  }, [phase]);
  const [folder, setFolder] = useState<BatchFolder | null>(null);
  const [scanned, setScanned] = useState(0);
  const folderInput = useRef<HTMLInputElement>(null);
  const activeDocuments = folder?.documents ?? documents;
  const [labels, setLabels] = useState<BatchLabel[]>([]);
  const [consent, setConsent] = useState(false);
  const [approvedOnly, setApprovedOnly] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);
  const leases = useRef<BatchExportJob[]>([]);
  const operation = useRef<AbortController | null>(null);
  const disposed = useRef(false);
  const releaseJobs = () => {
    for (const job of leases.current) job.release();
    leases.current = [];
  };
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      operation.current?.abort();
      for (const job of leases.current) job.release();
    };
  }, []);

  const loading = phase === "loading";
  const checking = phase === "checking";
  const running = phase === "running";
  const busy = loading || checking || running || saving;
  const warnings = labels.some(label => !label.error && !label.skipped && label.warnings.length > 0
    && (!retrying || result?.labels.find(entry => entry.id === label.id)?.status === "failed"));
  const ready = labels.some(label => label.job && !label.error && !label.skipped)
    || (retrying && !!result?.labels.some(label => label.status === "failed"));
  const close = () => {
    if (busy) { operation.current?.abort(); return; }
    releaseJobs();
    onClose();
  };

  async function loadFolder(source: string | readonly File[]) {
    if (operation.current) return;
    releaseJobs();
    const controller = new AbortController();
    operation.current = controller;
    setError(null);
    setScanned(0);
    setLabels([]);
    setPhase("loading");
    exportBegan();
    let failed = false;
    try {
      const next = await readBatchFolder(source, controller.signal, count => {
        if (!disposed.current) setScanned(count);
      });
      if (!disposed.current && !controller.signal.aborted) {
        setFolder(next);
        setSelected(new Set(next.documents.map(document => document.id)));
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        failed = true;
        if (!disposed.current) setError(errMsg(cause));
      }
    } finally {
      operation.current = null;
      if (!disposed.current) setPhase("select");
      exportEnded(failed);
    }
  }

  async function chooseFolder() {
    try {
      const source = await chooseBatchFolder();
      if (disposed.current) return;
      if (source === undefined) folderInput.current?.click();
      else if (source !== null) await loadFolder(source);
    } catch (cause) {
      if (!disposed.current) setError(errMsg(cause));
    }
  }

  async function check(retry = false) {
    if (operation.current || !selected.size) return;
    if (!retry) releaseJobs();
    setRetrying(retry);
    if (!retry) setResult(null);
    const controller = new AbortController();
    operation.current = controller;
    setConsent(false);
    setError(null);
    setPhase("checking");
    // Capture EVERY selected editor before the first await. An edit or a tab
    // switch during a slow font load must not mix different review moments.
    let next: BatchLabel[] = activeDocuments.filter(document => selected.has(document.id)).map(document => {
      const old = retry ? labels.find(label => label.id === document.id) : undefined;
      if (old && result?.labels.find(entry => entry.id === document.id)?.status !== "failed") return old;
      try {
        if (old?.job) return { ...old, warnings: [], error: undefined, skipped: undefined };
        const job = document.createJob({ pair });
        leases.current.push(job);
        return { id: document.id, title: document.title, job, warnings: [] };
      } catch (cause) {
        return { id: document.id, title: document.title, warnings: [], error: errMsg(cause) };
      }
    });
    setLabels(next);
    exportBegan();
    try {
      for (let index = 0; index < next.length && !controller.signal.aborted; index++) {
        const label = next[index];
        setProgress({ completed: index, total: next.length, title: label.title });
        if (!label.job || (retry && result?.labels.find(entry => entry.id === label.id)?.status !== "failed")) continue;
        let checked: BatchLabel;
        try {
          const warnings = await label.job.inspect();
          const skipped = approvedOnly && !await label.job.approved?.()
            ? t("Skipped: current artwork and output settings are not approved.") : undefined;
          checked = { ...label, warnings, skipped };
        }
        catch (cause) { checked = { ...label, error: errMsg(cause) }; }
        next = next.map((entry, entryIndex) => entryIndex === index ? checked : entry);
        if (!disposed.current) setLabels(next);
      }
      if (disposed.current) return;
      if (controller.signal.aborted) {
        if (retry) { setLabels(labels); setPhase("results"); }
        else {
          releaseJobs();
          setLabels([]);
          setPhase("select");
        }
      } else setPhase("review");
    } finally {
      operation.current = null;
      exportEnded(next.some(label => !!label.error));
    }
  }

  async function run() {
    if (operation.current || !ready || (warnings && !consent)) return;
    const controller = new AbortController();
    operation.current = controller;
    setPhase("running");
    setError(null);
    setProgress(null);
    exportBegan();
    let failed = false;
    try {
      const archive = await buildBatchArchive(labels, controller.signal, next => {
        if (!disposed.current) setProgress(next);
      }, undefined, { approvedOnly, previous: retrying ? result ?? undefined : undefined });
      failed = archive.labels.some(label => !!label.error);
      if (!disposed.current) { setResult(archive); setSavedName(null); }
    } catch (cause) {
      failed = true;
      if (!disposed.current) setError(errMsg(cause));
    } finally {
      operation.current = null;
      if (!disposed.current) setPhase("results");
      exportEnded(failed);
    }
  }

  async function save() {
    if (!result?.bytes || saving) return;
    setSaving(true);
    setError(null);
    exportBegan();
    let failed = false;
    try {
      if (approvedOnly) for (const exported of result.labels) {
        if (!exported.files.length) continue;
        const label = labels.find(label => label.id === exported.id);
        if (!await label?.job?.approved?.())
          throw new Error(t("Batch review is stale. Check the labels again before exporting."));
      }
      const description = t("Batch PDF ZIP");
      const saved = await saveThrough(result.bytes, {
        name: "labels.zip", type: "application/zip",
        filter: { name: description, extensions: ["zip"] },
        types: [{ description, accept: { "application/zip": [".zip"] } }],
      }, saveBytes);
      if (saved && !disposed.current) {
        setSavedName(baseName(saved.name));
        notify.success(t("Saved {{files}}", { files: baseName(saved.name) }), {
          id: "batch:save", action: revealAction(saved.target && "path" in saved.target ? saved.target.path : undefined),
        });
      }
    } catch (cause) {
      failed = true;
      if (!disposed.current) setError(errMsg(cause));
    } finally {
      if (!disposed.current) setSaving(false);
      exportEnded(failed);
    }
  }

  const files = result?.labels.reduce((count, label) => count + label.files.length, 0) ?? 0;
  const selectionDescription = folder
    ? t("Select saved labels from this folder. Files and open tabs are not changed.")
    : t("Select open tabs. Current edits are included without saving or switching tabs.");
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1}>{t("Batch PDF export")}</DialogTitle>
          <DialogDescription>{phase === "select" ? selectionDescription
            : t("These PDFs use the state and output settings captured when you checked the labels.")}</DialogDescription>
        </DialogHeader>
        <input ref={folderInput} type="file" hidden multiple {...{ webkitdirectory: "" }}
          aria-label={t("Batch folder files")} onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) void loadFolder(files);
          }} />
        {phase === "select" && <>
          <Label className="flex items-start gap-3">
            <Checkbox checked={approvedOnly} onCheckedChange={setApprovedOnly} />
            <span>{t("Export approved artwork only")}</span>
          </Label>
          <p className="text-xs text-muted-foreground">{t("Only exact approvals for the current content and output settings are included. Warning consent cannot override this filter.")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void chooseFolder()}>{t("Choose label folder…")}</Button>
            {folder && <Button variant="outline" onClick={() => {
              setFolder(null);
              setSelected(new Set(documents.map(document => document.id)));
              setError(null);
            }}>{t("Use open tabs")}</Button>}
          </div>
          {folder && <>
            <p className="break-all text-sm font-medium">{folder.name}</p>
            <p className="text-xs text-muted-foreground">{t("Only this selected folder is read. Include the matching .master files. Saved links never grant access outside the folder.")}</p>
            {!folder.documents.length && <p role="status">{t("No .label files found in this folder.")}</p>}
            {folder.issues.length > 0 && <ul className="max-h-24 overflow-y-auto text-xs text-destructive-text">
              {folder.issues.map((issue, index) => <li key={index} className="break-words">{issue}</li>)}
            </ul>}
          </>}
        </>}
        {phase === "select" ? (
          <fieldset className="flex max-h-[45dvh] flex-col gap-3 overflow-y-auto">
            <legend className="mb-3 font-medium">{t("Labels to export")}</legend>
            {activeDocuments.map(document => (
              <Label key={document.id} className="flex items-center gap-3 py-1">
                <Checkbox checked={selected.has(document.id)} onCheckedChange={checked => setSelected(previous => {
                  const next = new Set(previous);
                  if (checked) next.add(document.id); else next.delete(document.id);
                  return next;
                })} />
                <span className="min-w-0 break-words">{document.title}{document.unsaved ? ` · ${t("Unsaved tab")}` : ""}</span>
              </Label>
            ))}
          </fieldset>
        ) : (
          <ul className="max-h-[45dvh] divide-y overflow-y-auto text-sm">
            {labels.map(label => {
              const exported = result?.labels.find(entry => entry.id === label.id);
              return (
                <li key={label.id} className="flex flex-col gap-1 py-3">
                  <p className="break-words font-medium">{label.title}</p>
                  {label.error && <p className="break-words text-destructive-text">{label.error}</p>}
                  {label.skipped && <p className="break-words text-muted-foreground">{label.skipped}</p>}
                  {label.warnings.length > 0 && <ul className="flex flex-col gap-1">
                    {label.warnings.map((warning, index) => <li key={index} className="break-words text-muted-foreground">{warning}</li>)}
                  </ul>}
                  {phase === "review" && !label.error && !label.skipped && !label.warnings.length && <p className="text-muted-foreground">{t("No preflight warnings.")}</p>}
                  {phase === "results" && <>
                    {exported?.files.map(file => <p key={file} className="break-all text-muted-foreground">{file}</p>)}
                    {exported?.error && exported.error !== label.error && <p className="break-words text-destructive-text">{exported.error}</p>}
                    {exported?.skipped && exported.skipped !== label.skipped && <p className="break-words text-muted-foreground">{exported.skipped}</p>}
                    {!exported?.files.length && !label.error && !label.skipped && !exported?.error && !exported?.skipped && <p className="text-muted-foreground">{t("Not exported.")}</p>}
                  </>}
                </li>
              );
            })}
          </ul>
        )}
        {loading && <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <p>{t("Reading selected folder…")}</p>
          <p className="text-muted-foreground">{t("Project files checked: {{count}}", { count: scanned })}</p>
        </div>}
        {(checking || running) && <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <p>{checking ? t("Checking labels…") : t("Building batch PDFs…")}</p>
          {progress && <>
            <progress className="w-full" max={progress.total} value={progress.completed} aria-label={t("Batch progress")} />
            <p className="break-words text-muted-foreground">{t("{{done}} of {{total}}: {{name}}", {
              done: progress.completed, total: progress.total, name: progress.title,
            })}</p>
          </>}
          <p className="text-xs text-muted-foreground">{t("Cancel stops after the current label operation. Completed PDFs are kept.")}</p>
        </div>}
        {phase === "review" && warnings && <Label className="flex items-start gap-3">
          <Checkbox checked={consent} onCheckedChange={setConsent} />
          <span>{t("I reviewed the warnings and want to export these labels anyway.")}</span>
        </Label>}
        {phase === "results" && <div role="status" className="flex flex-col gap-2">
          <p>{result?.cancelled ? t("Batch cancelled. Completed PDFs are available below.") : t("Batch finished.")}</p>
          <p>{t("PDFs ready to save: {{count}}", { count: files })}</p>
          <p>{t("Completed: {{completed}}. Skipped: {{skipped}}. Failed: {{failed}}. Cancelled: {{cancelled}}. Retried: {{retried}}.", {
            completed: result?.labels.filter(label => label.status === "completed").length ?? 0,
            skipped: result?.labels.filter(label => label.status === "skipped").length ?? 0,
            failed: result?.labels.filter(label => label.status === "failed").length ?? 0,
            cancelled: result?.labels.filter(label => label.status === "cancelled").length ?? 0,
            retried: result?.labels.filter(label => label.attempts > 1).length ?? 0,
          })}</p>
          {savedName && <p>{t("Saved {{files}}", { files: savedName })}</p>}
        </div>}
        {error && <p role="alert" className="break-words text-destructive-text">{error}</p>}
        <p className="text-xs text-muted-foreground">{t("One ZIP, with a separate folder for each label. Existing export destinations are not changed. ZIP size is limited to 128 MiB.")}</p>
        <DialogFooter>
          {busy ? <Button variant="outline" disabled={saving} onClick={() => operation.current?.abort()}>{t("Cancel")}</Button> : <>
            <Button variant="outline" onClick={close}>{phase === "results" ? t("Close") : t("Cancel")}</Button>
            {phase === "select" && <Button disabled={!selected.size} onClick={() => void check()}>{t("Check selected labels")}</Button>}
            {phase === "review" && <>
              <Button variant="outline" onClick={() => { releaseJobs(); setPhase("select"); }}>{t("Change selection")}</Button>
              <Button disabled={!ready || (warnings && !consent)} onClick={() => void run()}>{t("Build batch ZIP")}</Button>
            </>}
            {phase === "results" && <>
              <Button variant="outline" onClick={() => { releaseJobs(); setResult(null); setPhase("select"); }}>{t("Change selection")}</Button>
              <Button variant="outline" disabled={!result?.labels.some(label => label.status === "failed")} onClick={() => void check(true)}>{t("Retry failed labels")}</Button>
              <Button disabled={!result?.bytes} onClick={() => void save()}>{t("Save ZIP…")}</Button>
            </>}
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
