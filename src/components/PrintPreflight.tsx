import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t, useCachedT } from "@/i18n";
import type { Layer } from "@/model/layers";
import type { PrintPreflightIssue } from "@/printPreflight";
import { useStableCallback } from "@/useStableCallback";
import { describeCodeIssue } from "@/codePreflight";
import { preflightRepair } from "@/preflightRepair";
import type { PreflightPreviewInput } from "@/preflightPreview";
import { PreflightFixPreview } from "./PreflightFixPreview";

export function describePrintPreflightIssue(issue: PrintPreflightIssue): string {
  switch (issue.code) {
    case "invalid-layer": return issue.message;
    case "code-quiet-zone": case "code-obstruction": case "code-trim": case "code-contrast": case "code-destination":
      return describeCodeIssue(issue);
    case "text-wrap-overflow": return t("Printed text exceeds its {{width}} pt wrap width. It needs {{required}} pt; long words are not clipped.",
      { width: issue.widthPt.toFixed(2), required: issue.requiredPt.toFixed(2) });
    case "text-line-overlap": return t("Printed line outlines overlap at {{leading}} leading. Preview an increase to at least {{minimum}}.",
      { leading: issue.leading.toFixed(2), minimum: (Math.ceil((issue.minimumLeading + 1e-7) * 100) / 100).toFixed(2) });
    case "font-weight-substitution": return t("Requested weight {{requested}} prints with {{name}} (weight {{actual}}). Import the intended face or choose a different weight.",
      { requested: issue.requested, actual: issue.actual, name: issue.name ?? issue.family });
    case "missing-font-face": return t("The {{face}} face of {{family}} is missing. Import the font again or choose another family.",
      { face: issue.face, family: issue.family });
    case "missing-artwork": return t("Missing artwork. Attach the image or turn this layer off.");
    case "barcode-digit-overlap": return t("Barcode digit groups {{a}} and {{b}} may overlap. Check the outline and spacing.",
      { a: issue.firstGroup + 1, b: issue.secondGroup + 1 });
    case "small-text": return t("Text is {{size}} pt. Check readability below {{min}} pt.",
      { size: issue.sizePt.toFixed(2), min: issue.minimumPt });
    case "low-image-resolution": return t("{{ppi}} ppi at print size. Use a larger image or reduce its size to reach {{min}} ppi.",
      { ppi: Math.floor(issue.ppi), min: issue.minimumPpi });
    case "insufficient-bleed": {
      const edge = issue.edge && { left: t("Left"), right: t("Right"), top: t("Top"), bottom: t("Bottom") }[issue.edge];
      const message = t(issue.source === "document"
        ? "Bleed is {{actual}} pt. Open Settings and increase bleed to at least {{required}} pt, or confirm a smaller bleed with your printer."
        : "Artwork covers {{actual}} pt of bleed. Extend this image past the trim to cover {{required}} pt.",
      { actual: issue.availablePt.toFixed(2), required: issue.requiredPt.toFixed(2) });
      return edge ? `${edge}: ${message}` : message;
    }
  }
}

type Review = {
  issues: PrintPreflightIssue[]; layers: readonly Layer[]; standalone: boolean; approvalWarning?: string | null;
  preview?: PreflightPreviewInput;
};
interface Corrections {
  layers: readonly Layer[];
  revision: unknown;
  apply: (layer: Layer, patch: Partial<Layer>) => void;
}
type Correction = { layer: Layer; patch: Partial<Layer> };

export interface PrintPreflightController {
  inspect: (review: Review) => Promise<boolean>;
  dialog: ReactNode;
}

/** Export pauses before image processing or writing. Tab closure must release
 * the waiting export too, or Quit could wait forever on a vanished dialog. */
export function usePrintPreflight(
  active: boolean, showLayer: (id: string) => void, errors: Readonly<Record<string, string>> = {},
  reviewApproval?: () => void, corrections?: Corrections,
): PrintPreflightController {
  const t = useCachedT();
  const issuePrefix = useId();
  const [review, setReview] = useState<Review | null>(null);
  const [correction, setCorrection] = useState<Correction | null>(null);
  const pending = useRef<((proceed: boolean) => void) | null>(null);
  const navigating = useRef(false);
  const finish = (proceed: boolean) => {
    pending.current?.(proceed);
    pending.current = null;
    setReview(null);
    setCorrection(null);
  };
  useEffect(() => {
    finish(false);
    return () => { pending.current?.(false); };
  }, [active, corrections?.revision]);
  const inspect = useStableCallback((next: Review) => new Promise<boolean>(resolve => {
    if (!active || (corrections && next.layers !== corrections.layers)) return resolve(false);
    pending.current?.(false);
    pending.current = resolve;
    navigating.current = false;
    setCorrection(null);
    setReview(next);
  }));
  if (!review) return { inspect, dialog: null };
  const names = new Map(review.layers.map(layer => [layer.id, layer.name]));
  const issues: PrintPreflightIssue[] = [
    ...Object.entries(errors).map(([id, message]): PrintPreflightIssue =>
      ({ code: "invalid-layer", severity: "error", layerIds: [id], message })),
    ...review.issues.filter(issue => issue.severity !== "error" || !issue.layerIds.some(id => errors[id])),
  ];
  const blocking = issues.filter(issue => issue.severity === "error");
  const recommendations = issues.filter(issue => issue.severity !== "error");
  let description = t("No issues found in the checked artwork. Confirm press requirements with your printer.");
  if (blocking.length) description = t("Fix blocking errors before exporting. Recommendations do not block export.");
  else if (issues.length || review.approvalWarning)
    description = t("Recommendations do not block export. Review them against your printer’s requirements.");
  const groups = [
    { title: t("Blocking errors"), issues: blocking, approvalWarning: null, tone: "text-destructive-text" },
    { title: t("Recommendations"), issues: recommendations, approvalWarning: review.approvalWarning, tone: "text-warning-text" },
  ];
  const dialog = (
    <Dialog open={active} onOpenChange={open => { if (!open) finish(false); }}>
      <DialogContent className={correction ? "max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-4xl" : "max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-lg"} finalFocus={() => !navigating.current}>
        <DialogHeader>
          <DialogTitle>{t("Print preflight")}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {correction && review.preview && <PreflightFixPreview input={review.preview} layers={review.layers}
          layer={correction.layer} patch={correction.patch} onCancel={() => setCorrection(null)}
          onApply={() => {
            if (!active || !corrections || corrections.layers !== review.layers) return finish(false);
            const { layer, patch } = correction;
            // Release the waiting export before changing its frozen artwork.
            // Apply uses the editor's ordinary, single-step label override path.
            navigating.current = true;
            finish(false);
            corrections.apply(layer, patch);
          }} />}
        {groups.map(group => (group.issues.length > 0 || group.approvalWarning) && (
          <section key={group.title} aria-label={group.title}>
            <h3 className={group.tone}>{group.title}</h3>
            {group.approvalWarning && <p role="alert" className="mt-2 wrap-anywhere rounded-md bg-warning-soft p-2 text-warning-text">{group.approvalWarning}</p>}
            <ul className="divide-y text-sm">
              {group.issues.map((issue, index) => {
                const id = issue.layerIds[0];
                const descriptionId = `${issuePrefix}-${issue.severity}-${index}`;
                const layer = review.layers.find(layer => layer.id === id);
                const patch = layer && corrections && review.preview ? preflightRepair(issue, layer) : null;
                return (
                  <li key={index} className="flex flex-col items-start gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      {id && <p className="font-medium">{names.get(id) ?? id}</p>}
                      <p id={descriptionId} className={issue.severity === "error" ? "text-destructive-text" : "text-muted-foreground"}>{describePrintPreflightIssue(issue)}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                    {patch && layer && <Button variant="outline" size="sm" aria-describedby={descriptionId}
                      aria-label={t("Preview correction: {{name}}", { name: layer.name })}
                      onClick={() => setCorrection({ layer, patch })}>{t("Preview correction")}</Button>}
                    {id && <Button variant="outline" size="sm"
                      aria-label={t("Show layer: {{name}}", { name: names.get(id) ?? id })}
                      aria-describedby={descriptionId}
                      onClick={() => { navigating.current = true; finish(false); showLayer(id); }}>
                      {t("Show layer")}
                    </Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <DialogFooter>
          <Button variant="outline" onClick={() => finish(false)}>{review.standalone ? t("Close") : t("Cancel")}</Button>
          {review.standalone && !blocking.length && !correction && reviewApproval && (
            <Button onClick={() => { navigating.current = true; finish(false); reviewApproval(); }}>
              {t("Artwork approval…")}
            </Button>
          )}
          {!review.standalone && <Button disabled={blocking.length > 0 || !!correction} onClick={() => finish(true)}>{t("Export anyway")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { inspect, dialog };
}
