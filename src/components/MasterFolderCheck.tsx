import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { checkMasterFolder, type FolderCheckProgress, type FolderCheckResult, type FolderProposal } from "@/masterFolderCheck";
import { chooseUsageFolder } from "@/masterUsageFiles";
import type { PreviewLabel } from "./MasterLabelComparison";

export function MasterFolderCheck({ proposal, active, onCompare }: {
  proposal: FolderProposal; active: boolean;
  onCompare: (entry: PreviewLabel, button: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [running, setRunning] = useState<FolderProposal | null>(null);
  const [attempted, setAttempted] = useState<FolderProposal | null>(null);
  const [progress, setProgress] = useState<FolderCheckProgress>({ phase: "inventory", count: 0 });
  const [result, setResult] = useState<{ proposal: FolderProposal; data: FolderCheckResult } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => { controller.current?.abort(); controller.current = null; setRunning(null); }, [proposal, active]);
  const busy = active && running === proposal;
  const data = result?.proposal === proposal ? result.data : null;
  async function run(folder: string | readonly File[]) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setRunning(proposal); setAttempted(proposal); setResult(null); setNotice(""); setError("");
    setProgress({ phase: "inventory", count: 0 });
    try {
      const data = await checkMasterFolder(folder, proposal, current.signal, value => {
        if (!current.signal.aborted) setProgress(value);
      });
      if (!current.signal.aborted) setResult({ proposal, data });
    } catch (cause) {
      if (!current.signal.aborted) setError(errMsg(cause));
    } finally {
      if (controller.current === current) { controller.current = null; setRunning(null); }
    }
  }
  async function choose() {
    const current = new AbortController();
    controller.current = current; setRunning(proposal); setError(""); setNotice("");
    try {
      const folder = await chooseUsageFolder();
      if (current.signal.aborted) return;
      if (folder === undefined) input.current?.click();
      else if (folder !== null) { await run(folder); return; }
    } catch (cause) {
      if (!current.signal.aborted) setError(errMsg(cause));
    } finally {
      if (controller.current === current) { controller.current = null; setRunning(null); }
    }
  }
  let status = notice || t("Folder labels have not been checked.");
  if (data) status = "";
  else if (attempted && attempted !== proposal)
    status = t("The proposal changed. Choose the folder again to validate the new proposal.");
  if (busy) {
    status = progress.phase === "inventory"
      ? t("Reading folder: {{count}} project files", { count: progress.count })
      : t("Checking linked labels: {{count}} of {{total}}", { count: progress.count, total: progress.total });
  }
  const totals = data?.labels.flatMap(row => row.issues) ?? [];
  return <section aria-label={t("Folder validation")} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-xs/5">
    <h3 className="text-sm font-medium">{t("Folder validation")}</h3>
    <p className="text-muted-foreground">{t("Check saved linked labels against this proposed master and selected shared files. Files and the editor stay unchanged. Only the chosen folder is checked.")}</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose()}>{t("Check linked labels in a folder…")}</Button>
      {busy && <Button variant="outline" size="sm" onClick={() => {
        controller.current?.abort(); controller.current = null; setRunning(null); setResult(null);
        setNotice(t("Usage scan cancelled. Partial results were discarded."));
      }}>{t("Cancel")}</Button>}
    </div>
    <input type="file" hidden multiple ref={element => { input.current = element; element?.setAttribute("webkitdirectory", ""); }} aria-label={t("Check linked labels in a folder…")}
      onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; if (files.length) void run(files); }} />
    <div role="status" aria-live="polite">
      {status}
      {busy && progress.path && <p className="wrap-anywhere">{progress.path}</p>}
    </div>
    {error && <p role="alert" className="text-destructive-text wrap-anywhere">{error}</p>}
    {data && <>
      <p className="font-medium">{data.complete ? t("Folder check complete") : t("Folder check incomplete. Unchecked files are not a pass.")}</p>
      <p className="wrap-anywhere">{data.scan.root}</p>
      <p>{t("{{affected}} affected, {{unaffected}} unaffected, {{unchecked}} unchecked, {{unrelated}} use another master", {
        affected: data.labels.filter(row => row.affected === true).length,
        unaffected: data.labels.filter(row => row.affected === false).length,
        unchecked: data.labels.filter(row => row.unchecked).length, unrelated: data.unrelated,
      })}</p>
      <p>{t("{{errors}} errors, {{advisories}} advisories", { errors: totals.filter(issue => issue.severity === "error").length, advisories: totals.filter(issue => issue.severity === "advisory").length })}</p>
      {data.scan.issues.map((issue, index) => <p key={index} className="text-attention-text wrap-anywhere">{issue.path}: {issue.detail}</p>)}
      <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto">
        {data.labels.map(row => <li key={row.path} className="rounded-md bg-muted/50 p-2 wrap-anywhere">
          <p className="font-medium">{row.path}</p>
          <p>{row.affected === null && t("Unchecked")}{row.affected === true && t("Affected")}{row.affected === false && t("Unaffected")}{row.unchecked && row.affected !== null && <> · {t("Unchecked")}</>}</p>
          <p>{t("{{errors}} errors, {{advisories}} advisories", { errors: row.issues.filter(issue => issue.severity === "error").length, advisories: row.issues.filter(issue => issue.severity === "advisory").length })}</p>
          {row.issues.length > 0 && <ul>{row.issues.map((issue, index) => <li key={index} className={issue.severity === "error" ? "text-destructive-text" : "text-attention-text"}>{issue.severity === "error" ? t("Error") : t("Advisory")}: {issue.message}</li>)}</ul>}
          {row.compare && <Button variant="ghost" size="sm" onClick={event => onCompare({ source: "picked", key: "picked", title: row.path, read: row.compare! }, event.currentTarget)}>{t("Show visual comparison")}</Button>}
        </li>)}
      </ul>
      <p className="text-muted-foreground">{t("This is a read-only snapshot, not press certification. Saving the master does not save or repair these labels.")}</p>
    </>}
  </section>;
}
