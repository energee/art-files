import { useEffect, useMemo, useRef, useState } from "react";
import type { LibraryEntry } from "@/components/MasterPicker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTranslation } from "@/i18n";
import { cn, errMsg } from "@/lib/utils";
import { chooseUsageFolder, reviewUsageRepair, saveUsageRepair, scanUsageFolder, type UsageRepairReview } from "@/masterUsageFiles";
import { analyzeMasterUsage, type UsageScan, type UsageStatus } from "@/model/masterUsage";

export function MasterUsageExplorer({ library, disabled, inline = false, active = true, selectedId, onClose, onBusyChange }: {
  library: Record<string, LibraryEntry>;
  disabled: boolean;
  inline?: boolean;
  active?: boolean;
  selectedId?: string;
  onClose?: () => void;
  onBusyChange?: (busy: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [scan, setScan] = useState<UsageScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<UsageRepairReview | null>(null);
  const [count, setCount] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [scope, setScope] = useState("all");
  const input = useRef<HTMLInputElement>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const inlinePanel = useRef<HTMLElement>(null);
  const repairTrigger = useRef<HTMLButtonElement | null>(null);
  const hadReview = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (active) onBusyChange?.(busy); }, [active, busy, onBusyChange]);
  useEffect(() => {
    if (review) reviewPanel.current?.focus();
    else if (hadReview.current && active) repairTrigger.current?.focus();
    hadReview.current = !!review;
  }, [active, review]);
  useEffect(() => {
    if (!inline) return;
    if (active) inlinePanel.current?.focus();
    else {
      controller.current?.abort();
      controller.current = null;
      setBusy(false);
      setReview(null);
    }
  }, [inline, active]);
  const analysis = useMemo(() => scan ? analyzeMasterUsage(scan) : null, [scan]);
  const repairAvailable = scan?.complete && !scan.files.some((file) => file.kind === "master" && file.error && !file.id);
  const status: Record<UsageStatus, string> = {
    resolved: t("ID matched"), missing: t("Missing in folder"), unknown: t("Unknown or outside folder"),
    stale: t("Outdated saved path"), redirected: t("Path points to another ID"),
    ambiguous: t("Ambiguous master ID"), invalid: t("Invalid or unsupported file"),
  };
  const legend: Record<UsageStatus, string> = {
    resolved: t("One readable master has the saved ID. Any saved path agrees."),
    missing: t("The saved path is inside the fully checked folder, but no master exists there or with the saved ID."),
    unknown: t("No matching master was found, but its path is absent, outside the folder, or the scan is incomplete. This does not prove it is missing."),
    stale: t("The saved ID was found at a different path. The old path is absent or outside the folder."),
    redirected: t("The saved path now contains a different master ID. The label still depends on its saved ID."),
    ambiguous: t("Distinct selected files share a master ID. No file is chosen automatically."),
    invalid: t("A relevant file cannot be read or its metadata is invalid or unsupported. See file errors."),
  };

  function cancel() {
    controller.current?.abort(); controller.current = null;
    setBusy(false); setReview(null); setNotice(t("Usage scan cancelled. Partial results were discarded."));
  }
  function changeOpen(value: boolean) {
    if (!value) {
      controller.current?.abort(); controller.current = null;
      setBusy(false); setReview(null);
      if (inline) onClose?.();
      else {
        setScan(null); setNotice(""); setError(""); setSearch(""); setFilter("all"); setScope("all");
      }
    }
    setOpen(value);
  }
  async function run(folder: string | readonly File[]) {
    const current = new AbortController();
    controller.current?.abort(); controller.current = current;
    setBusy(true); setCount(0); setScan(null); setReview(null); setNotice(""); setError("");
    try {
      const result = await scanUsageFolder(folder, current.signal, setCount);
      if (!current.signal.aborted) setScan(result);
    } catch (cause) {
      if (!current.signal.aborted) setError(errMsg(cause));
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }
  async function choose() {
    const current = new AbortController();
    controller.current = current; setBusy(true); setError(""); setNotice("");
    try {
      const folder = await chooseUsageFolder();
      if (current.signal.aborted) return;
      if (folder === undefined) input.current?.click();
      else if (folder !== null) { await run(folder); return; }
    } catch (cause) {
      if (!current.signal.aborted) setError(errMsg(cause));
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }
  async function repair(labelPath?: string) {
    if (!scan) return;
    const current = new AbortController();
    controller.current?.abort(); controller.current = current;
    setBusy(true); setError(""); setNotice("");
    try {
      if (labelPath) {
        const next = await reviewUsageRepair(scan, labelPath, current.signal);
        if (!current.signal.aborted) setReview(next);
      } else if (review) {
        const saved = await saveUsageRepair(review, current.signal);
        if (!current.signal.aborted && saved) {
          setReview(null);
          setNotice(t("Repaired copy created: {{path}}. The original label, master and library are unchanged.", { path: saved }));
        }
      }
    } catch (cause) {
      if (!current.signal.aborted) { setError(errMsg(cause)); setReview(null); }
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }
  const query = search.trim().toLocaleLowerCase();
  const matches = (values: (string | undefined)[]) => values.some((value) => value?.toLocaleLowerCase().includes(query));
  const groups = analysis?.groups.flatMap((group) => {
    if (scope === "selected" && selectedId && group.id !== selectedId) return [];
    const masterMatch = matches([group.id, library[group.id]?.name, library[group.id]?.path, ...group.masters.flatMap((file) => [file.name, file.path, file.error])]);
    const labels = group.labels.filter((entry) => {
      if (filter === "issues" && entry.status === "resolved") return false;
      if (filter !== "all" && filter !== "issues" && entry.status !== filter) return false;
      return masterMatch || matches([entry.label.path, entry.label.hint]);
    });
    const duplicate = group.masters.length > 1;
    const invalidMaster = group.masters.some((file) => file.error);
    const showMasterIssue = (filter === "issues" && (duplicate || invalidMaster))
      || (filter === "ambiguous" && duplicate) || (filter === "invalid" && invalidMaster);
    if (filter !== "all" && !labels.length && !showMasterIssue) return [];
    if (!masterMatch && !labels.length) return [];
    return [{ ...group, labels }];
  }) ?? [];
  const invalid = analysis?.invalid.filter((file) =>
    (scope !== "selected" || !selectedId || file.id === selectedId)
    && (filter === "all" || filter === "issues" || filter === "invalid")
    && matches([file.path, file.id, file.error])) ?? [];

  const description = t("Review saved master IDs and paths. Relink only after reviewing a matching ID. Originals, masters and the library are never changed.");
  const content = <>
      {inline ? <p className="text-sm text-muted-foreground">{description}</p> : <DialogHeader>
        <DialogTitle>{t("Master usage")}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>}
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <p className="text-xs text-muted-foreground">{t("Only the selected folder is read. Artwork and fonts are not loaded or checked. Saved paths and remembered library locations never grant access to other folders. Browser results cover only files supplied by its folder picker.")}</p>
        {selectedId && <div className="flex flex-col gap-2">
          <ToggleGroup variant="outline" size="sm" value={[scope]} aria-label={t("Usage result scope")}
            onValueChange={(values) => { if (values[0]) setScope(values[0]); }}>
            <ToggleGroupItem value="all">{t("All usage")}</ToggleGroupItem>
            <ToggleGroupItem value="selected">{t("Selected master")}</ToggleGroupItem>
          </ToggleGroup>
          <p className="wrap-anywhere text-xs text-muted-foreground">{t("Master ID: {{id}}", { id: selectedId })}</p>
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose()}>{t("Choose usage folder")}</Button>
          {busy && <Button variant="outline" size="sm" onClick={cancel}>{t("Cancel")}</Button>}
          <p role="status" className="text-sm">{busy ? t("Checking usage: {{count}} project files…", { count }) : notice}</p>
        </div>
        <input ref={input} type="file" hidden multiple {...{ webkitdirectory: "" }} aria-label={t("Usage folder files")} onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) void run(files);
        }} />
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {review && <section ref={reviewPanel} tabIndex={-1} aria-label={t("Review saved path repair")} className="flex flex-col gap-2 rounded-lg border p-3">
          <h3 className="text-sm font-medium">{t("Review saved path repair")}</h3>
          <p className="wrap-anywhere text-xs">{review.labelPath}</p>
          <p className="wrap-anywhere text-xs">{t("Selected folder: {{folder}}", { folder: `${scan?.root}/${review.labelPath.split("/").slice(0, -1).join("/")}` })}</p>
          <p className="wrap-anywhere text-xs">{t("Saved master ID: {{id}}", { id: review.masterId })}</p>
          <p className="wrap-anywhere text-xs">{t("Old saved path: {{path}}", { path: review.oldHint })}</p>
          <p className="wrap-anywhere text-xs">{t("New saved path: {{path}}", { path: review.newHint })}</p>
          <p className="wrap-anywhere text-xs">{t("Matching master: {{path}}", { path: review.masterPath })}</p>
          <p className="text-xs text-muted-foreground">{t("Only the saved path changes. The master ID, label data, approvals and all archived assets are preserved. Files are checked again before creating the copy.")}</p>
          <Alert><AlertDescription>{scan?.native
            ? t("Choose a new .label filename in the original label folder. Existing files cannot be overwritten.")
            : t("After downloading, move the repaired .label into the original label folder shown above before opening it. Keep the selected folder structure so relative master and asset paths still work.")}</AlertDescription></Alert>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void repair()}>{scan?.native ? t("Confirm and save repaired copy…") : t("Confirm and download repaired label")}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setReview(null)}>{t("Cancel")}</Button>
          </div>
        </section>}
        {!scan && !busy && !notice && <p className="text-sm text-muted-foreground">{t("No folder selected. Choose the folder containing your labels and masters. Nothing is scanned automatically.")}</p>}
        {scan && <>
          <p className="wrap-anywhere text-sm">{t("Selected folder: {{folder}}", { folder: scan.root || t("Empty folder selection") })}</p>
          {!scan.native && notice && <Alert><AlertDescription>{t("After downloading, move the repaired .label into the original label folder shown above before opening it. Keep the selected folder structure so relative master and asset paths still work.")}</AlertDescription></Alert>}
          <p className="text-xs text-muted-foreground">{t("Paths below are relative to this folder. Only .label and .master files are inspected. Choose the folder again to refresh this snapshot.")}</p>
          {!scan.complete && <Alert><AlertDescription>{t("Some paths were not checked. Unresolved dependencies remain unknown rather than being reported missing.")}</AlertDescription></Alert>}
          {scan.issues.length > 0 && <details><summary className="cursor-pointer text-sm">{t("Skipped or unreadable paths")}</summary><ul className="mt-2 flex flex-col gap-1 text-xs">{scan.issues.map((issue, index) => <li key={index} className="wrap-anywhere">{issue.path}: {issue.detail}</li>)}</ul></details>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input className="min-w-0 sm:flex-1" aria-label={t("Search usage paths, names or IDs")} placeholder={t("Search usage paths, names or IDs")} value={search} onChange={(event) => setSearch(event.target.value)} />
            <Select value={filter} onValueChange={(value) => setFilter(value ?? "all")} items={{ all: t("All usage"), issues: t("Usage issues only"), ...status }}>
              <SelectTrigger aria-label={t("Filter usage status")}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>
                <SelectItem value="all">{t("All usage")}</SelectItem>
                <SelectItem value="issues">{t("Usage issues only")}</SelectItem>
                {Object.entries(status).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
              </SelectGroup></SelectContent>
            </Select>
          </div>
          <details><summary className="cursor-pointer text-sm">{t("Usage status legend")}</summary><dl className="mt-2 flex flex-col gap-2 text-xs">{Object.entries(status).map(([key, text]) => <div key={key}><dt className="font-medium">{text}</dt><dd className="text-muted-foreground">{legend[key as UsageStatus]}</dd></div>)}</dl></details>
          {!scan.files.length && <p className="text-sm">{t("No .label or .master files were found in the checked selection.")}</p>}
          {!!scan.files.length && !groups.length && !invalid.length && <p role="status" className="text-sm">{t("No usage results match this search and filter.")}</p>}
          <div className="flex flex-col gap-3" aria-label={t("Usage by master ID")}>
            {groups.map((group) => <section key={group.id} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
              <h3 className="wrap-anywhere text-sm font-medium">{group.masters[0]?.name ?? library[group.id]?.name ?? group.id}</h3>
              <p className="wrap-anywhere text-xs">{t("Saved master ID: {{id}}", { id: group.id })}</p>
              {group.masters.length > 1 && <p className="text-sm font-medium text-destructive-text">{status.ambiguous}</p>}
              {group.masters.map((file) => <p key={file.path} className="wrap-anywhere text-xs">{file.path}{file.error && `: ${status.invalid}`}</p>)}
              {!group.masters.length && <p className="text-xs text-muted-foreground">{t("No matching master in selected folder.")}</p>}
              {library[group.id]?.path && <p className="wrap-anywhere text-xs text-muted-foreground">{t("Remembered library location (not read): {{path}}", { path: library[group.id].path })}</p>}
              {!group.labels.length && <p className="text-xs text-muted-foreground">{t("No dependent labels in these results. Other folders were not checked.")}</p>}
              <ul className="flex flex-col gap-2">{group.labels.map((entry) => <li key={entry.label.path} className="flex min-w-0 flex-col gap-1 text-xs">
                <strong className={cn("wrap-anywhere", ["missing", "redirected", "ambiguous", "invalid"].includes(entry.status) && "text-destructive-text")}>{status[entry.status]}: {entry.label.path}</strong>
                {entry.label.hint && <span className="wrap-anywhere text-muted-foreground">{t("Saved path: {{path}}", { path: entry.label.hint })}</span>}
                {entry.status === "redirected" && entry.hintedMaster?.id && <span className="wrap-anywhere">{t("Path contains master ID: {{id}}", { id: entry.hintedMaster.id })}</span>}
                {repairAvailable && ["stale", "redirected"].includes(entry.status) && entry.masters.length === 1 && !entry.masters[0].error && <Button className="self-start" size="sm" variant="outline" disabled={busy || !!review} onClick={(event) => {
                  repairTrigger.current = event.currentTarget;
                  void repair(entry.label.path);
                }}>{t("Review relink…")}</Button>}
              </li>)}</ul>
            </section>)}
          </div>
          {invalid.length > 0 && <section className="flex flex-col gap-2" aria-label={t("Invalid or unsupported files")}>
            <h3 className="text-sm font-medium">{t("Invalid or unsupported files")}</h3>
            <ul className="flex flex-col gap-2 text-xs">{invalid.map((file) => <li key={file.path} className="wrap-anywhere"><strong>{file.path}</strong>{file.id && ` (${file.id})`}: {file.error}</li>)}</ul>
          </section>}
        </>}
      </div>
      <DialogFooter><Button variant="outline" onClick={() => changeOpen(false)}>{inline ? t("Back") : t("Close")}</Button></DialogFooter>
  </>;
  if (inline) return <section ref={inlinePanel} hidden={!active} tabIndex={-1} aria-label={t("Master usage")}
    className={cn("min-h-0 flex-1 flex-col gap-3 outline-offset-2", active ? "flex" : "hidden")}>{content}</section>;
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger disabled={disabled} render={<Button variant="secondary" size="sm" />}>{t("Master usage…")}</DialogTrigger>
    <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-3xl">{content}</DialogContent>
  </Dialog>;
}
