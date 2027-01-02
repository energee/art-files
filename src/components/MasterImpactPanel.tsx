import { useEffect, useState } from "react";
import { useTranslation } from "@/i18n";
import { readKnownRecentLabels, useKnownLabels } from "@/masterImpact";
import { canPreviewLabel, type KnownLabel } from "@/model/masterImpact";
import { Button } from "@/components/ui/button";

/** Sample live tabs once per review. Resolve recent files separately so the
 * operator can already inspect open labels while disk reads are pending. */
export function useImpactLabels(masterId: string | undefined) {
  const getKnownLabels = useKnownLabels();
  const [known, setKnown] = useState<KnownLabel[]>([]);
  const [checking, setChecking] = useState(false);
  const [unavailable, setUnavailable] = useState<number | null>(0);
  useEffect(() => {
    if (!masterId) return;
    let cancelled = false;
    const open = getKnownLabels();
    setKnown(open);
    setUnavailable(0);
    setChecking(true);
    void readKnownRecentLabels(open).then((result) => {
      if (cancelled) return;
      setKnown([...open, ...result.labels]);
      setUnavailable(result.unavailable);
      setChecking(false);
    }, () => {
      if (cancelled) return;
      setUnavailable(null);
      setChecking(false);
    });
    return () => { cancelled = true; };
  }, [masterId, getKnownLabels]);
  return { known, checking, unavailable };
}

export function ImpactPanel({ affected, checking, unavailable, as, onCompare }: {
  affected: KnownLabel[] | null;
  checking: boolean;
  unavailable: number | null;
  as?: boolean;
  onCompare?: (entry: KnownLabel, button: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const saved = affected?.filter((entry) => entry.filePath || entry.saved) ?? [];
  const drafts = affected?.filter((entry) => !entry.filePath && !entry.saved) ?? [];
  function row(entry: KnownLabel) {
    let source = t("Unsaved tab");
    if (entry.source === "recent") source = t("Recent file");
    else if (entry.filePath || entry.saved) source = t("Open tab");
    return <li key={entry.key} className="flex min-w-0 items-center justify-between gap-2">
      <div className="min-w-0 wrap-anywhere" title={entry.filePath ?? undefined}>
        <span>{entry.title}</span>
        <span className="block text-muted-foreground">{source}</span>
      </div>
      {onCompare && canPreviewLabel(entry) &&
        <Button variant="outline" size="xs" className="shrink-0 touch:min-h-tap"
          aria-label={`${t("Compare")}: ${entry.title} (${source})`}
          onClick={event => onCompare(entry, event.currentTarget)}>{t("Compare")}</Button>}
    </li>;
  }
  return (
    <section aria-label={t("Affected existing labels")}
      className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/50 p-3 text-xs/5">
      <h3 className="text-sm font-medium">{t("Affected existing labels")}</h3>
      {as ? <>
        <p>{t("Save As creates a new master. Existing labels keep the original; this label switches to the new master.")}</p>
        <p className="text-muted-foreground">{t("Overwriting the original master file can still change labels that reopen that path.")}</p>
      </> : <>
        <div role="status">
          {checking && t("Checking known labels…")}
          {!checking && !affected && t("The effect on other labels could not be estimated.")}
          {!checking && affected && (saved.length
            ? t("{{count}} saved label", { count: saved.length })
            : t("No affected saved labels found in open tabs or accessible recent files."))}
        </div>
        {saved.length > 0 && (
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto overscroll-contain" tabIndex={0} aria-label={t("{{count}} saved label", { count: saved.length })}>
            {saved.map(row)}
          </ul>
        )}
        {drafts.length > 0 && <>
          <p className="text-muted-foreground">{t("Unsaved tabs are shown separately and are not existing saved files.")}</p>
          <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto overscroll-contain" tabIndex={0} aria-label={t("Unsaved tab")}>{drafts.map(row)}</ul>
        </>}
        {unavailable === null && <p role="alert">{t("Recent files could not be checked.")}</p>}
        {unavailable !== null && unavailable > 0 && <p>{t("{{count}} recent file could not be checked", { count: unavailable })}</p>}
        {!!affected?.length && <p className="text-muted-foreground">{t("Saved labels pick up changes when reopened. Open tabs can review and apply the update.")}</p>}
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">{t("What was checked?")}</summary>
          <div className="mt-2 flex flex-col gap-2">
            <p>{t("Open tab rows use current edits. Recent file rows use saved contents and may differ.")}</p>
            <p>{t("The estimate compares layer settings, values, images and fonts. Saved artwork loads only for a comparison.")}</p>
            <p>{t("Only open tabs and accessible recent label files are checked. Other files and the master library are not a label index. No folders are scanned or permissions requested.")}</p>
          </div>
        </details>
      </>}
    </section>
  );
}
