import { useMemo } from "react";
import { useTranslation } from "@/i18n";
import { masterChanges, type Doc } from "@/model/edit";
import type { planMasterSwitch } from "@/model/masterSwitch";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MasterComparison } from "./MasterPreview";

export function MasterSwitchReview({ current, plan, update, dirty, busy, onCancel, onApply }: {
  current: Doc;
  plan: ReturnType<typeof planMasterSwitch>;
  update: boolean;
  dirty: boolean;
  busy: boolean;
  onCancel: () => void;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  const { displaced, next } = plan;
  const conflict = dirty && update;
  const changed = useMemo(() => {
    if (!update) return [];
    const changes = masterChanges(current.master, next.master, next.label);
    return [...new Set(changes.filter((c) => c.kind !== "promote").map((c) => c.layerName))];
  }, [current, next, update]);
  const groups = [
    [t("Changed in the master"), changed],
    [t("Fields set aside"), displaced.fields],
    [t("Artwork changing or hidden"), displaced.artwork],
    [t("Variants set aside"), displaced.variants],
    [t("Layers no longer visible"), displaced.layers],
  ] as const;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <DialogContent showCloseButton={!busy} className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
        <DialogHeader className="pr-6">
          <DialogTitle>{update ? t("Review master update") : t("Switch master")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {update ? next.master.name : t("From “{{from}}” to “{{to}}”", { from: current.master.name, to: next.master.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain text-xs/5">
          <div role="region" aria-label={t("Changes to review")} className="flex flex-col gap-3 rounded-lg border p-3">
            <h3 className="text-sm font-medium">{t("Changes to review")}</h3>
            <dl className="grid gap-3 wrap-anywhere">
              {groups.map(([name, items]) => items.length > 0 && (
                <div key={name} className="grid gap-x-4 sm:grid-cols-[12rem_1fr]">
                  <dt className="font-medium">{name}</dt><dd>{items.join(", ")}</dd>
                </div>
              ))}
            </dl>
            <p className="text-muted-foreground">{t("Your label edits stay with this label. Fields and variants that no longer fit are set aside. Undo restores this label and its artwork.")}</p>
          </div>
          <div role="region" aria-label={t("Visual comparison")} className="rounded-lg border p-3">
            <MasterComparison before={{ ...current, assets: plan.before }} after={{ ...next, assets: plan.after }} />
          </div>
        </div>
        <DialogFooter className="flex-row flex-wrap justify-end">
          {dirty && <p role="alert" className="w-full text-xs font-medium text-destructive-text">{conflict
            ? t("This tab has unsaved master edits. Undo them or save a separate master before applying an update.")
            : t("This will replace unsaved master edits in this tab.")}</p>}
          <Button disabled={busy} variant="outline" onClick={onCancel}>{t("Cancel")}</Button>
          <Button disabled={busy || conflict} onClick={onApply}>{update ? t("Apply update") : t("Switch master")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
