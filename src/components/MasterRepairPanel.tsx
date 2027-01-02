import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fontFilter, fontTypes } from "@/filePickers";
import { openThrough, readTarget, type FileTarget } from "@/files";
import { FONT_FAMILIES } from "@/fontCatalog";
import { readImportedFont } from "@/fontImport";
import { t, useTranslation } from "@/i18n";
import { packAssets, readArchiveFile, type LabelAsset } from "@/labelfile";
import { brokenRepairBindings, missingRepairImages, repairLayers, repairMasterBinding, repairMasterFont, repairMasterImage, type MasterRepair, type RepairLayer } from "@/masterRepair";

async function readRepairTarget(target: FileTarget): Promise<LabelAsset> {
  if ("path" in target) return readTarget(target);
  const file = await target.handle.getFile();
  return { name: file.name, bytes: await readArchiveFile(file) };
}

async function readRepairFonts(readers: (() => Promise<LabelAsset>)[]) {
  if (readers.length < 1 || readers.length > 3) throw new Error(t("Choose one to three font files."));
  const files: LabelAsset[] = [];
  const sizes: Record<string, LabelAsset> = {};
  for (const read of readers) {
    const file = await read();
    sizes[String(files.length)] = file;
    packAssets({}, { customImages: sizes });
    files.push(file);
  }
  return readImportedFont(files);
}

interface MasterRepairPanelProps {
  repair: MasterRepair;
  busy: boolean;
  onChange: (repair: MasterRepair) => void;
  onRun: (action: () => Promise<void>) => Promise<void>;
  onSave: () => Promise<void>;
  onDiscard: () => void;
}

export function MasterRepairPanel({ repair, busy, onChange, onRun, onSave, onDiscard }: MasterRepairPanelProps): React.JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  const imageInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);
  const imageTarget = useRef<RepairLayer | null>(null);
  const fontTarget = useRef<string | null>(null);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const images = missingRepairImages(repair);
  const bindings = brokenRepairBindings(repair.json);
  const blocked = repair.report.findings.length > 0 || repair.fontProblems.length > 0 || repair.preservationErrors.length > 0;
  let saveStatus = t("No findings in checked data.");
  if (busy) saveStatus = t("Working…");
  else if (blocked) saveStatus = t("Resolve the remaining findings before saving a repaired copy.");
  else if (!repair.changes.length) saveStatus = t("No staged changes.");

  async function chooseImage(target: RepairLayer) {
    const page = target.value.role === "background" || target.value.role === "mask" || target.value.asset === "texture" || target.value.asset === "mask";
    const extensions = page ? ["png", "jpg", "jpeg", "webp"] : ["png", "jpg", "jpeg", "webp", "svg"];
    const selected = await openThrough({ filter: { name: t("Image"), extensions }, types: [{ description: t("Image"), accept: { "image/*": extensions.map((extension) => `.${extension}`) } }] });
    if (selected === undefined) {
      imageTarget.current = target;
      if (imageInput.current) {
        imageInput.current.accept = extensions.map((extension) => `.${extension}`).join(",");
        imageInput.current.click();
      }
    }
    else if (selected) onChange(await repairMasterImage(repair, target, await readRepairTarget(selected)));
  }

  async function chooseFont(previous: string) {
    const selected = await openThrough({ filter: fontFilter(), types: fontTypes(), multiple: true });
    if (selected === undefined) { fontTarget.current = previous; fontInput.current?.click(); }
    else if (selected) {
      const { id: fontId, font } = await readRepairFonts(selected.map((target) => () => readRepairTarget(target)));
      onChange(await repairMasterFont(repair, previous, fontId, font));
    }
  }

  return <section ref={panel} tabIndex={-1} className="flex min-h-0 min-w-0 flex-col gap-3 rounded-lg border p-3 outline-offset-2" aria-label={t("Staged repairs")} aria-busy={busy}>
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="text-sm font-medium">{t("Staged repairs")}</h3>
      <p className="truncate text-xs text-muted-foreground" title={repair.location}>{repair.location}</p>
    </div>
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain">
    <p className="text-xs text-muted-foreground">{t("Review each change, then save an independent copy. The original and your current label stay unchanged. Page image replacements affect every layer using that page slot. Detaching keeps a numeric Y position, or uses 0 for a relative position.")}</p>
    {images.length > 0 && <h4 className="text-sm font-medium">{t("Missing artwork")}</h4>}
    {images.map((layer) => <div key={`${layer.variant ?? "base"}:${layer.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/50 p-2 text-xs">
      <span className="min-w-0 break-words">{layer.label}: {String(layer.value.name || layer.id)}: {String(layer.value.asset)}</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void onRun(() => chooseImage(layer))}>{t("Relink image…")}</Button>
    </div>)}
    {repair.fontProblems.length > 0 && <h4 className="text-sm font-medium">{t("Unavailable fonts")}</h4>}
    {repair.fontProblems.map((previous) => <fieldset key={previous} className="min-w-0 rounded-md border p-2">
      <legend className="max-w-full break-all px-1 text-xs font-medium">{previous}</legend>
      <div className="flex flex-wrap gap-2">
        {Object.entries(FONT_FAMILIES).map(([fontId, family]) => <Button key={fontId} size="sm" variant="outline" disabled={busy}
          onClick={() => void onRun(async () => { onChange(await repairMasterFont(repair, previous, fontId)); })}>{t("Replace with {{font}}", { font: family.label })}</Button>)}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onRun(() => chooseFont(previous))}>{t("Import Font…")}</Button>
      </div>
    </fieldset>)}
    {bindings.length > 0 && <h4 className="text-sm font-medium">{t("Master data and bindings")}</h4>}
    {bindings.map((layer, index) => {
      const key = `${layer.variant ?? "base"}:${layer.id}`;
      const listId = `${id}-targets-${index}`;
      return <div key={key} className="flex flex-col gap-2 text-sm">
        <label htmlFor={`${id}-binding-${index}`}>{t("Reference target for {{layer}}", { layer: `${layer.label}: ${layer.value.name || layer.id}` })}</label>
        <div className="flex flex-wrap gap-2">
          <Input id={`${id}-binding-${index}`} list={listId} className="min-w-32 flex-1" disabled={busy} value={targets[key] ?? ""}
            onChange={(event) => setTargets({ ...targets, [key]: event.target.value })} />
          <datalist id={listId}>{repairLayers(repair.json).filter((candidate) => candidate.variant === layer.variant && candidate.id !== layer.id && candidate.value.enabled)
            .map((candidate) => <option key={candidate.id} value={candidate.id}>{String(candidate.value.name || candidate.id)}</option>)}</datalist>
          <Button size="sm" variant="outline" disabled={busy || !targets[key]?.trim()} onClick={() => void onRun(async () => {
            onChange(await repairMasterBinding(repair, layer, targets[key].trim()));
          })}>{t("Retarget")}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void onRun(async () => {
            onChange(await repairMasterBinding(repair, layer, null));
          })}>{t("Detach reference")}</Button>
        </div>
      </div>;
    })}
    <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-3 text-xs" role="status" aria-live="polite">
      <h4 className="text-sm font-medium">{t("Changes to review")}</h4>
      {repair.changes.length ? <ul className="flex list-disc flex-col gap-1 pl-4">{repair.changes.map((change, index) => <li key={index}>{change}</li>)}</ul> : <p>{t("No staged changes.")}</p>}
      {repair.report.findings.map((finding, index) => <p key={index}>{finding.detail}</p>)}
      {repair.preservationErrors.length > 0 && <p>{t("Resolve all findings before saving. Unsupported archive data cannot be discarded.")} {repair.preservationErrors.join(", ")}</p>}
      {!blocked && <p>{t("No findings in checked data.")}</p>}
    </div>
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      <p role="status" className="mr-auto w-full text-xs text-muted-foreground">
        {saveStatus}
      </p>
      <Button size="sm" variant="outline" disabled={busy} onClick={onDiscard}>{t("Discard repairs")}</Button>
      <Button size="sm" disabled={busy || blocked || !repair.changes.length} onClick={() => void onRun(onSave)}>{t("Save repaired copy…")}</Button>
    </div>
    <input ref={imageInput} type="file" hidden accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label={t("Replacement image")}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        const target = imageTarget.current;
        event.currentTarget.value = "";
        imageTarget.current = null;
        if (file && target) void onRun(async () => { onChange(await repairMasterImage(repair, target, { name: file.name, bytes: await readArchiveFile(file) })); });
      }} />
    <input ref={fontInput} type="file" hidden multiple aria-label={t("Replacement font files")}
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        const previous = fontTarget.current;
        event.currentTarget.value = "";
        fontTarget.current = null;
        if (files.length && previous) void onRun(async () => {
          const { id: fontId, font } = await readRepairFonts(files.map((file) => async () => ({ name: file.name, bytes: await readArchiveFile(file) })));
          onChange(await repairMasterFont(repair, previous, fontId, font));
        });
      }} />
  </section>;
}
