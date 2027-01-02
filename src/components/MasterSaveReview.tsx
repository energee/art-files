// MasterSaveReview.tsx — the dialog between an edit and the template
// (docs/plans/label-first-editing.md, Task 7). Alongside promotion choices,
// it estimates the impact on known labels before writing a shared master.
//
// Three kinds of row:
//   * STRUCTURAL and fill-contract rows (added / removed / moved / renamed /
//     property) are already in the edited master. They are plain text, no
//     checkbox — undoing one is ⌘Z's job, not a save option.
//   * PROMOTE rows are the label's own deviations — its overrides (design) and
//     its values (content, on the layer's own `lines` / `asset` / `value`
//     path) — offered for folding into the template. Off by default, because
//     a label's nudge is the label's until someone says otherwise. This
//     dialog is the only promotion path — the inspector's override badge
//     resets, it never promotes.
//   * FILE rows share individual assets separately, never through bulk promotion.
//
// Presentational: it reports which promote rows were ticked and lets the
// caller do the writing (edit.ts's applyPromotions).
import type { TFunction } from "i18next";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { applyPromotions, type MasterChange } from "@/model/edit";
import { deepEqual } from "@/model/merge";
import type { LabelFile, Master } from "@/model/layers";
import type { MasterAssets } from "@/model/files";
import { assetChoices, masterAssetsForSave, masterSaveProblem, validateMasterSave, type MasterAssetChange } from "@/model/masterPromotion";
import { MasterLabelComparison, type PreviewLabel } from "./MasterLabelComparison";
import { MasterFolderCheck } from "./MasterFolderCheck";
import { sameBytes } from "@/model/masterAssetManifest";
import { affectedLabels } from "@/model/masterImpact";
import { ImpactPanel, useImpactLabels } from "./MasterImpactPanel";
import { guideValueTarget } from "@/model/guideAnchor";
import { guideRelationshipText, type LengthUnit } from "@/rulers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn, errMsg } from "@/lib/utils";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

/** Stable per-row key, also the `data-row` the tests drive — base-ui mints
 *  its own `id` on a Checkbox, so the row's identity rides on a data
 *  attribute instead. EVERY discriminator joins in: an override and a fill
 *  value on the same layer share a path ("lines" for text, "asset" for an
 *  image), and without `source` one checkbox drove both rows. */
const rowId = (c: MasterChange) =>
  [c.kind, c.layerId, c.path, c.source].filter((s) => s !== undefined).join("-");

// Use the inspector's vocabulary. Preserve an unknown property rather than
// dropping a change from the review.
const propertyNames: Record<string, string> = {
  name: "Layer name", enabled: "Enabled", locked: "Locked", lines: "Text", asset: "Image",
  x: "X", y: "Y", size: "Size", value: "Value", rotation: "Rotation", align: "Align",
  fontFamily: "Font", leading: "Line spacing", headerScale: "Heading scale", width: "Wrap width",
  w: "Width", h: "Height", fit: "Fit", tintRaster: "Tint raster", "style.fill": "Fill",
  "style.layer": "Plate", "style.stroke": "Stroke Color", "style.strokeWidth": "Stroke Width",
  "style.strokeLayer": "Stroke Plate", "style.uppercase": "Uppercase", "style.letterSpacing": "Letter spacing",
  "binding.side": "Binding side", "binding.gap": "Gap", "binding.to": "Bound to",
  title: "Field label", choices: "Choices", placeholder: "Placeholder", input: "Input",
  min: "Minimum", max: "Maximum", suffix: "Suffix", showDigits: "Show digits",
  symbology: "Symbology", moduleW: "Module width", ecLevel: "Error correction",
};
function val(v: unknown, path: string | undefined, unit: LengthUnit, t: TFunction): string {
  if (path === "guideX" || path === "guideY") {
    const target = guideValueTarget(path, v);
    return target ? guideRelationshipText(target, unit, t) : t("none");
  }
  if (typeof v === "boolean") return v ? t("On") : t("Off");
  if (v === undefined || v === null || v === "") return t("none");
  if (typeof v === "number" && (path === "x" || path === "y")) return `${v} pt`;
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** What one entry of a list is called: a Choice by its title, else its value,
 *  a text line by its text, a plain string as itself. */
const entryName = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return String(v);
  const o = v as { title?: string; value?: unknown; text?: string };
  return String(o.title ?? o.value ?? o.text ?? JSON.stringify(v));
};

/** Text is ordered and can contain repeated lines. Comparing it as a set
 *  would hide a reorder and could report two different beers as “1 → 1”. */
function lineText(value: unknown, t: TFunction): string {
  const text = Array.isArray(value) ? value.map(entryName).join("\n") : value;
  return text ? `"${text}"` : t("none");
}

/** A fill vocabulary reads as its count and the ONE entry that came or went,
 *  not as its JSON. leafPaths treats an array as a single leaf, so a
 *  vocabulary arrives here whole: eight
 *  tier objects stringified is not something anyone can review, and the review
 *  is the only thing between a learned value and the template
 *  (docs/plans/choice-input.md, Task 7).
 *
 *  One entry swapped for another names both. More than that falls back to the
 *  counts alone: naming two of five changes is worse than naming none, because
 *  it reads as the whole story. */
function listText(from: readonly unknown[], to: readonly unknown[]): string {
  const key = (v: unknown) => JSON.stringify(v);
  const before = from.map(key);
  const after = to.map(key);
  const added = to.filter((v) => !before.includes(key(v)));
  const removed = from.filter((v) => !after.includes(key(v)));
  const counts = `${from.length} → ${to.length}`;
  if (added.length === 1 && removed.length === 0) return `${counts} (+ "${entryName(added[0])}")`;
  if (removed.length === 1 && added.length === 0) return `${counts} (− "${entryName(removed[0])}")`;
  if (removed.length === 1 && added.length === 1)
    return `${counts} ("${entryName(removed[0])}" → "${entryName(added[0])}")`;
  return counts;
}

/** A content change and a design override may share the same path. */
function rowText(c: MasterChange, unit: LengthUnit, t: TFunction): React.ReactNode {
  if (c.kind === "promote" && c.source === "layer") return t("Include whole layer in master");
  switch (c.kind) {
    case "added": return t("Added to the master");
    case "removed": return t("Removed from the master");
    case "moved": return t("Reordered");
    case "renamed": return t('Renamed from "{{name}}"', { name: String(c.from) });
    default: {
      const path = c.path ?? "";
      const name = c.source === "value" ? t("Filled value") : t(propertyNames[path] ?? path);
      let change: string;
      if (path === "lines") {
        const before = lineText(c.from, t);
        const after = lineText(c.to, t);
        change = before === after ? t("Text formatting changed") : `${before} → ${after}`;
      } else if (Array.isArray(c.from) || Array.isArray(c.to)) {
        change = listText(Array.isArray(c.from) ? c.from : [], Array.isArray(c.to) ? c.to : []);
      } else {
        change = `${val(c.from, path, unit, t)} → ${val(c.to, path, unit, t)}`;
      }
      return <><span className="text-muted-foreground">{name}: </span><span className="whitespace-pre-wrap tabular-nums">{change}</span></>;
    }
  }
}

function byLayer(changes: readonly MasterChange[]) {
  const groups = new Map<string, MasterChange[]>();
  for (const change of changes) {
    const group = groups.get(change.layerId);
    if (group) group.push(change);
    else groups.set(change.layerId, [change]);
  }
  return [...groups.values()];
}

export function assetDescription(change: MasterAssetChange, t: TFunction): string {
  let role: string;
  switch (change.kind) {
    case "texture": role = t("Background texture"); break;
    case "mask": role = t("Metallic mask"); break;
    case "font": role = t("Font"); break;
    case "image": role = t("Image"); break;
  }
  const before = change.kind === "font" ? change.before?.family : change.before?.name;
  const after = change.kind === "font" ? change.file.family : change.file?.name;
  let action: string;
  if (!after) action = t("Remove {{name}}", { name: before });
  else if (!before) action = t("Add {{name}}", { name: after });
  else if (before === after) action = t("Replace {{name}}", { name: after });
  else action = `${before} → ${after}`;
  return `${role}: ${action}`;
}

function sameFileChoice(before: MasterAssetChange | undefined, after: MasterAssetChange): boolean {
  if (!before || before.kind !== after.kind) return false;
  const same = (a: { name: string; bytes: Uint8Array } | undefined, b: { name: string; bytes: Uint8Array } | undefined) =>
    a === b || !!a && !!b && a.name === b.name && sameBytes(a.bytes, b.bytes);
  if (before.kind === "font" && after.kind === "font")
    return before.file.family === after.file.family && (["regular", "semibold", "bold"] as const)
      .every((face) => same(before.file.faces[face], after.file.faces[face]));
  if (before.kind !== "font" && after.kind !== "font") return same(before.file, after.file);
  return false;
}

export function MasterSaveReview(props: {
  open: boolean;
  /** edit.ts's masterChanges() for this save. */
  changes: readonly MasterChange[];
  /** The variant a promotion would be written into, named — undefined for the
   *  base master. Shown because promotion is otherwise invisible: the same
   *  tick writes `master.layers` or `variants.collab.layers` depending on the
   *  version you switched to (Task 12). */
  target?: string;
  as?: boolean;
  /** Actual bound destination, never an inferred library path or Save As suggestion. */
  file?: string;
  /** The app's length unit, for a custom guide's position. Absent = points. */
  unit?: LengthUnit;
  /** The baseline, live document and available template artwork. */
  impact?: {
    before: Master;
    master: Master;
    label: LabelFile;
    version?: string;
    importedFonts?: ReadonlySet<string>;
    beforeAssets?: MasterAssets;
    assetsFor?: (master: Master) => MasterAssets;
  };
  error?: string;
  onCancel: () => void;
  onConfirm: (promote: MasterChange[], assets: MasterAssetChange[]) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState<ReadonlyMap<string, MasterChange>>(() => new Map());
  const [shared, setShared] = useState<ReadonlyMap<string, MasterAssetChange>>(() => new Map());
  const [previewShown, setPreviewShown] = useState(false);
  const [previewLabel, setPreviewLabel] = useState<PreviewLabel | null>(null);
  const compareTrigger = useRef<HTMLButtonElement | null>(null);
  const previewId = useId();
  const comparisonSection = useRef<HTMLElement>(null);
  const comparisonButton = useRef<HTMLButtonElement>(null);
  function focusComparison() {
    const section = comparisonSection.current;
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "start" });
  }
  useEffect(() => {
    if (previewShown) focusComparison();
  }, [previewShown]);
  const { known, checking, unavailable } = useImpactLabels(props.open && !props.as ? props.impact?.before.id : undefined);

  const { included, optional, choices } = useMemo(() => {
    const choices = props.changes.filter((c) => c.kind === "promote");
    return {
      included: byLayer(props.changes.filter((c) => c.kind !== "promote")),
      optional: byLayer(choices),
      choices,
    };
  }, [props.changes]);
  // Consent belongs to the reviewed change, not just its layer/property key.
  const selected = useMemo(() => choices.filter((c) => deepEqual(ticked.get(rowId(c)), c)), [choices, ticked]);
  // Validate dependent choices together, also for Save As. A failed estimate
  // for a different label must not be mistaken for an invalid promotion.
  const promotion = useMemo(() => {
    if (!props.impact) return null;
    const { master, label, version, importedFonts } = props.impact;
    try {
      return { master: applyPromotions(master, label, selected, version, importedFonts).master };
    } catch (error) {
      return { error: errMsg(error) };
    }
  }, [props.impact, selected]);
  const files = useMemo(() => {
    if (!props.impact?.assetsFor || !promotion?.master) return [];
    const { before, beforeAssets, assetsFor } = props.impact;
    return assetChoices(before, beforeAssets ?? {}, assetsFor(promotion.master), promotion.master);
  }, [props.impact, promotion]);
  const selectedFiles = useMemo(() => files.filter((file) => sameFileChoice(shared.get(file.key), file)), [files, shared]);
  const selectedFileKeys = new Set(selectedFiles.map((file) => file.key));
  const needsFiles = files.some((file) => file.required && !selectedFileKeys.has(file.key));
  const afterAssets = useMemo(() => {
    if (!props.impact || !promotion?.master) return undefined;
    return masterAssetsForSave(promotion.master, props.impact.beforeAssets ?? {}, selectedFiles).assets;
  }, [props.impact, promotion, selectedFiles]);
  const validation = useMemo(() => {
    if (!props.impact || !promotion?.master || !afterAssets) return null;
    const baseline = { master: props.impact.before, assets: props.impact.beforeAssets ?? {} };
    return {
      master: promotion.master, assets: afterAssets, baseline,
      problem: masterSaveProblem(promotion.master, afterAssets, baseline),
      hasFonts: Object.keys(afterAssets.fonts ?? {}).length > 0,
    };
  }, [props.impact, promotion, afterAssets]);
  const folderProposal = useMemo(() => validation ? {
    before: validation.baseline.master, master: validation.master,
    beforeAssets: validation.baseline.assets, assets: validation.assets,
  } : null, [validation]);
  const [checkedFiles, setCheckedFiles] = useState<{ proposal: typeof validation; error?: string } | null>(null);
  useEffect(() => {
    if (!validation || validation.problem || !validation.hasFonts) return;
    let cancelled = false;
    void validateMasterSave(validation.master, validation.assets, validation.baseline).then(
      () => { if (!cancelled) setCheckedFiles({ proposal: validation }); },
      (error: unknown) => { if (!cancelled) setCheckedFiles({ proposal: validation, error: errMsg(error) }); },
    );
    return () => { cancelled = true; };
  }, [validation]);
  const checkingFiles = !!validation && !validation.problem && validation.hasFonts && checkedFiles?.proposal !== validation;
  const validationError = promotion?.error ?? validation?.problem
    ?? (checkedFiles?.proposal === validation ? checkedFiles?.error : undefined);
  const affected = useMemo(() => {
    if (!props.impact || props.as || !promotion?.master) return null;
    try {
      return affectedLabels(props.impact.before, promotion.master, known, props.impact.beforeAssets, afterAssets);
    } catch {
      return null;
    }
  }, [props.impact, props.as, promotion, known, afterAssets]);

  function showComparison(button: HTMLButtonElement, entry = previewLabel) {
    compareTrigger.current = button;
    setPreviewLabel(entry);
    if (previewShown) focusComparison();
    else setPreviewShown(true);
  }

  const allTicked = choices.length > 0 && selected.length === choices.length;
  const selectedCount = selected.length + selectedFiles.length;
  const total = props.changes.length - choices.length + selectedCount;
  const nothingToSave = !props.as && total === 0;
  const hasChoices = choices.length > 0 || files.length > 0;
  const showImpact = !!props.impact && (!!props.as || props.changes.length > 0 || files.length > 0);
  let destination = t("No original file is connected. Saving opens a file picker or downloads a copy.");
  if (props.as) destination = t("Save an independent master to a new destination or download a copy.");
  else if (props.file) destination = t("Save destination: {{file}}", { file: props.file });
  const toggle = (change: MasterChange) => setTicked((prev) => {
    const id = rowId(change);
    const next = new Map(prev);
    if (deepEqual(prev.get(id), change)) next.delete(id);
    else next.set(id, change);
    return next;
  });
  const toggleFile = (file: MasterAssetChange) => setShared((prev) => {
    const next = new Map(prev);
    if (sameFileChoice(prev.get(file.key), file)) next.delete(file.key);
    else next.set(file.key, file);
    return next;
  });

  return (
    <Dialog open={props.open} onOpenChange={(open) => { if (!open) props.onCancel(); }}>
      <DialogContent className={cn("max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg",
        showImpact && "md:max-w-3xl", previewShown && "md:max-w-5xl")}>
        <DialogHeader className="min-w-0 gap-1.5 pr-7">
          <DialogTitle>{props.as ? t("Save Master As") : t("Save Master")}</DialogTitle>
          <DialogDescription className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium text-foreground" title={props.impact?.master.name}>{props.impact?.master.name}</span>
            {props.target && <span className="max-w-[55%] truncate text-attention-text" title={props.target}>/ {props.target}</span>}
          </DialogDescription>
          <p className="line-clamp-2 text-left text-xs text-muted-foreground wrap-anywhere" title={destination}>{destination}</p>
          {props.impact && <div className="flex pt-1">
            <Button ref={comparisonButton} variant="outline" size="sm" aria-expanded={previewShown} aria-controls={previewId}
              onClick={event => showComparison(event.currentTarget)}>
              {previewShown ? t("Visual comparison") : t("Show visual comparison")}
            </Button>
          </div>}
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain">
          <div className={cn("flex flex-col gap-4", showImpact && "md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] md:items-start")}>
            <div role="region" aria-label={t("Changes to review")} className="flex min-w-0 flex-col gap-3 text-sm">
              {nothingToSave && !hasChoices && <p className="rounded-lg bg-muted/50 p-3 text-xs/5">
                {t("No changes to save in the master.")} {t("Cancel to return to this label.")}
              </p>}
              {included.length > 0 && (
                <section aria-label={t("Shared master changes")} className="rounded-lg bg-muted/50 p-3">
                  <h3 className="text-sm font-medium">{t("Shared master changes")}</h3>
                  <p className="mt-1 text-xs/5 text-muted-foreground">{t("Included in this save. Cancel and undo an edit to leave it out.")}</p>
                  {included.map((rows) => (
                    <div key={rows[0].layerId} className="mt-2 wrap-anywhere">
                      <h4 className="text-xs font-medium">{rows[0].layerName}</h4>
                      {rows.map((c, i) => (
                        <p key={i} data-row={rowId(c)} className={cn("text-xs/5", c.kind === "removed" && "text-destructive-text")}>
                          {rowText(c, props.unit ?? "pt", t)}
                        </p>
                      ))}
                    </div>
                  ))}
                </section>
              )}
              {choices.length > 0 && (
                <details open={included.length === 0} className="min-w-0 rounded-lg border p-3">
                  <summary className="cursor-pointer text-sm font-medium">
                    {t("Label-only unless selected")}
                    <span className="ml-2 text-xs text-muted-foreground tabular-nums">{t("{{selected}} of {{total}} selected", { selected: selected.length, total: choices.length })}</span>
                  </summary>
                  <p className="mt-2 text-xs/5 text-muted-foreground">
                    {props.target
                      ? t("Selected changes go into the {{target}} variant. The rest stay on this label.", { target: props.target })
                      : t("Selected changes go into the base master. The rest stay on this label.")}
                  </p>
                  {choices.length > 1 && (
                    <label className="mt-2 flex min-h-8 cursor-pointer items-center gap-2 px-2 text-xs font-medium touch:min-h-tap">
                      <Checkbox data-row="all" checked={allTicked} indeterminate={!allTicked && selected.length > 0}
                        onCheckedChange={() => setTicked(allTicked ? new Map() : new Map(choices.map((c) => [rowId(c), c])))} />
                      {t("Select all label changes")}
                    </label>
                  )}
                  {optional.map((rows) => (
                    <fieldset key={rows[0].layerId} className="mt-3 min-w-0">
                      <legend className="mb-1 px-2 text-xs font-medium wrap-anywhere">{rows[0].layerName}</legend>
                      {rows.map((c) => {
                        const row = rowId(c);
                        return (
                          <label key={row} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs/5 hover:bg-accent has-checked:bg-muted touch:min-h-tap">
                            <Checkbox data-row={row} checked={selected.includes(c)} onCheckedChange={() => toggle(c)} />
                            <span className="min-w-0 wrap-anywhere">{rowText(c, props.unit ?? "pt", t)}</span>
                          </label>
                        );
                      })}
                    </fieldset>
                  ))}
                </details>
              )}
              {files.length > 0 && (
                <fieldset className="min-w-0 rounded-lg border px-3 pb-3">
                  <legend className="px-1 font-medium">{t("Artwork and fonts")}</legend>
                  <p className="mt-1 mb-2 text-xs/5 text-muted-foreground">{t("Select file changes to share. Unselected changes stay on this label.")}</p>
                  {files.map((file) => (
                    <label key={file.key} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs/5 hover:bg-accent has-checked:bg-muted touch:min-h-tap">
                      <Checkbox data-row={file.key} checked={selectedFileKeys.has(file.key)} onCheckedChange={() => toggleFile(file)} />
                      <span className="min-w-0 wrap-anywhere">{assetDescription(file, t)}</span>
                      {file.required && <span className="ml-auto text-attention-text">{t("Required")}</span>}
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
            {showImpact && <div className="min-w-0 md:sticky md:top-0">
              <ImpactPanel as={props.as} checking={checking} affected={affected} unavailable={unavailable}
                onCompare={(entry, button) => showComparison(button, entry)} />
            </div>}
          </div>
          {!props.as && folderProposal && <MasterFolderCheck proposal={folderProposal} active={props.open}
            onCompare={(entry, button) => showComparison(button, entry)} />}
          {/* Reserve a viewport while the renderer loads so Compare scrolls to
              the artwork rather than stopping at the bottom of the change list. */}
          {props.impact && previewShown && <section ref={comparisonSection} tabIndex={-1} id={previewId} aria-label={t("Visual comparison")} className="flex min-h-full min-w-0 shrink-0 flex-col gap-3 rounded-lg border p-3 outline-offset-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("Visual comparison")}</h3>
              <Button variant="ghost" size="sm" aria-controls={previewId} onClick={() => {
                setPreviewShown(false);
                (compareTrigger.current?.isConnected ? compareTrigger.current : comparisonButton.current)?.focus();
              }}>{t("Hide visual comparison")}</Button>
            </div>
            <MasterLabelComparison before={props.impact.before} after={promotion?.master} beforeAssets={props.impact.beforeAssets}
              afterAssets={afterAssets} version={props.impact.version} target={props.target} as={props.as}
              affected={affected} selected={previewLabel} onSelect={setPreviewLabel} />
          </section>}
        </div>
        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          {(validationError || props.error) && (
            <p role="alert" className="max-h-20 w-full overflow-auto text-xs text-destructive-text wrap-anywhere">
              {t("Could not save master: {{error}}", { error: validationError || props.error })}
            </p>
          )}
          {checkingFiles && <p role="status" className="w-full text-xs text-muted-foreground">{t("Checking master files…")}</p>}
          {needsFiles && <p role="alert" className="w-full text-xs text-attention-text">
            {t("Select the required files or undo the changes that need them.")}
          </p>}
          {(choices.length > 0 || nothingToSave && hasChoices) && (
            <p role="status" className="mr-auto flex w-full flex-col gap-1 text-xs text-muted-foreground tabular-nums">
              {choices.length > 0 && <span>{t("Label-only changes kept on this label: {{count}}", { count: choices.length - selected.length })}</span>}
              {nothingToSave && hasChoices && <span>{t("Select changes to share, or cancel and save only this label.")}</span>}
            </p>
          )}
          <Button variant="ghost" size="sm" onClick={props.onCancel}>{t("Cancel")}</Button>
          <Button variant="attention" size="sm" disabled={!!validationError || checkingFiles || needsFiles || nothingToSave || (!props.as && checking)}
            onClick={() => props.onConfirm(selected, selectedFiles)}>{props.as ? t("Save Master As") : t("Save Master")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
