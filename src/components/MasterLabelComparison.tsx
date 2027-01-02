import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { labelFilter, labelTypes } from "@/filePickers";
import { openThrough, readNativeFile } from "@/files";
import { t, useTranslation } from "@/i18n";
import { LABEL_EXT, readArchiveFile } from "@/labelfile";
import { baseName, errMsg } from "@/lib/utils";
import { unpackLabel, type MasterAssets } from "@/model/files";
import type { LabelFile, Master } from "@/model/layers";
import { assetManifest, sameAssetManifest } from "@/model/masterAssetManifest";
import { canPreviewLabel, labelForImpact, type KnownLabel } from "@/model/masterImpact";
import { deepEqual } from "@/model/merge";
import { mergeMasterAssets } from "@/model/mergeMasterAssets";
import { COARSE, useMedia } from "@/usePhoneLayout";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

const MasterComparison = lazy(() => import("./MasterPreview").then(module => ({ default: module.MasterComparison })));

// A picked file belongs only to this review. Never register it as recent,
// follow master hints, or give the active editor its assets or save target.
export type PreviewLabel = KnownLabel | { source: "picked"; key: "picked"; title: string; read: () => Promise<Uint8Array> };
type Snapshot = { label: LabelFile; assets: MasterAssets };

async function readSnapshot(entry: PreviewLabel, masterId: string, signal: AbortSignal): Promise<Snapshot> {
  if (entry.source === "open") return { label: entry.label, assets: entry.assets ?? entry.getAssets!() };
  const bytes = await (entry.source === "picked" ? entry.read() : readNativeFile(entry.filePath!));
  signal.throwIfAborted();
  const { label, assets } = unpackLabel(bytes);
  if (!label || assets.collabLeft || assets.collabCenter) throw new Error(t("Open and save a copy of this older label before comparing it."));
  if (label.masterId !== masterId) throw new Error(t("This label was made with a different master"));
  // Don't combine an earlier impact estimate with artwork from another save.
  if (entry.source === "recent" && (!deepEqual(label, entry.label) || !sameAssetManifest(entry.assetManifest!, assetManifest(assets)))) {
    throw new Error(t("The saved label changed. Reopen Save Master to check it again."));
  }
  return { label, assets };
}

function useLabelSnapshot(entry: PreviewLabel | null, masterId: string) {
  const [result, setResult] = useState<{ entry: PreviewLabel; data?: Snapshot; error?: string } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!entry) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readSnapshot(entry, masterId, signal).then(data => {
      if (!signal.aborted) setResult({ entry, data });
    }, error => {
      if (!signal.aborted) setResult({ entry, error: errMsg(error) });
    });
    return () => controller.abort();
  }, [entry, masterId]);
  return result?.entry === entry ? result : null;
}

export function MasterLabelComparison({ before, after, beforeAssets, afterAssets, version, target, as, affected, selected, onSelect }: {
  before: Master; after?: Master; beforeAssets?: MasterAssets; afterAssets?: MasterAssets;
  version?: string; target?: string; as?: boolean; affected: KnownLabel[] | null;
  selected: PreviewLabel | null; onSelect: (entry: PreviewLabel | null) => void;
}) {
  const { t } = useTranslation();
  const coarse = useMedia(COARSE);
  const input = useRef<HTMLInputElement>(null);
  const [pickError, setPickError] = useState("");
  const result = useLabelSnapshot(selected, before.id);
  const data = result?.data;
  const comparison = useMemo(() => {
    if (!after || (selected && !data)) return null;
    const snapshot = (master: Master, assets?: MasterAssets) => {
      if (data) return { master, label: labelForImpact(data.label, master), assets: mergeMasterAssets(assets ?? {}, data.assets) };
      const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: version ? [version] : [], values: {} };
      return { master, label, assets };
    };
    return { before: snapshot(before, beforeAssets), after: snapshot(after, afterAssets) };
  }, [before, beforeAssets, after, afterAssets, version, selected, data]);

  // Unticking a change can make a comparison identical. Keep that selection
  // visible instead of silently switching back to the template.
  const options: PreviewLabel[] = affected?.filter(canPreviewLabel) ?? [];
  if (selected && !options.some(entry => entry.key === selected.key)) options.push(selected);
  const caption = (entry: PreviewLabel) => entry.source === "open"
    ? t("Open tab edits: {{name}}", { name: entry.title })
    : t("Saved label: {{name}}", { name: entry.title });

  async function pick() {
    setPickError("");
    try {
      const file = await openThrough({ filter: labelFilter(), types: labelTypes() });
      if (!input.current) return;
      if (file === undefined) input.current.click();
      else if (file) onSelect("path" in file
        ? { key: "picked", source: "picked", title: baseName(file.path), read: () => readNativeFile(file.path) }
        : { key: "picked", source: "picked", title: file.handle.name, read: async () => readArchiveFile(await file.handle.getFile()) });
    } catch (error) { setPickError(errMsg(error)); }
  }

  function content() {
    if (result?.error) return <p role="alert" className="text-xs text-destructive-text wrap-anywhere">
      {t("Could not open {{name}}: {{error}}", { name: result.entry.title, error: result.error })}
    </p>;
    if (!after) return <p role="status" className="text-xs">{t("Select compatible changes to preview the proposed master.")}</p>;
    if (!comparison) return <p role="status" className="text-xs">{t("Loading preview…")}</p>;
    return <Suspense fallback={<p role="status" className="text-xs">{t("Loading visual comparison…")}</p>}>
      <MasterComparison {...comparison} />
    </Suspense>;
  }

  return <div className="flex min-w-0 flex-col gap-3">
    {!as && <div className="flex min-w-0 flex-wrap items-center gap-2">
      {options.length > 0 && <Select value={selected?.key ?? "template"} onValueChange={key => {
        setPickError("");
        onSelect(options.find(entry => entry.key === key) ?? null);
      }}>
        <SelectTrigger aria-label={t("Preview document")} size="sm" className="min-w-0 max-w-full flex-1 basis-56 touch:min-h-tap">
          <SelectValue className="truncate">{selected ? caption(selected) : t("Template defaults")}</SelectValue>
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          <SelectGroup>
            <SelectItem value="template">{t("Template defaults")}</SelectItem>
            {options.map(entry => <SelectItem key={entry.key} value={entry.key}>{caption(entry)}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>}
      <Button variant="outline" size="sm" className="touch:min-h-tap" onClick={() => void pick()}>{t("Compare a .label file…")}</Button>
      <input ref={input} type="file" hidden accept={coarse ? undefined : LABEL_EXT} aria-label={t("Compare a .label file…")}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onSelect({ key: "picked", source: "picked", title: file.name, read: () => readArchiveFile(file) });
        }} />
    </div>}
    {pickError && <p role="alert" className="text-xs text-destructive-text wrap-anywhere">{pickError}</p>}
    <p className="text-xs/5 text-muted-foreground wrap-anywhere">
      {!selected && t("Template defaults show the selected changes without this label's values or overrides.")}
      {!selected && target && <> {t("Preview includes the {{target}} variant.", { target })}</>}
      {selected?.source === "open" && t("This preview uses current open tab edits and artwork, not the saved file.")}
      {selected && selected.source !== "open" && t("Saved contents of {{name}}. Comparing does not open or change this label.", {
        name: selected.source === "recent" ? selected.filePath : selected.title,
      })}
    </p>
    {content()}
  </div>;
}
