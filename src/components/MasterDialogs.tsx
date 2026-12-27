// MasterDialogs.tsx — the two questions about masters: a label whose master
// can't be found asks what to open it on (useOpenLabel.ts), and Save Master
// asks what to write into the master (useMasterSave.ts).
import { type ComponentType, lazy, Suspense } from "react";
import { DialogLoadFailed, DialogLoading } from "@/components/LazyDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { t as translate, useCachedT } from "@/i18n";
import type { LengthUnit } from "@/rulers";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { MasterSave } from "@/useMasterSave";
import type { OpenLabel } from "@/useOpenLabel";

// The review is opened rarely, so its module (and the checkbox only it uses)
// loads on first open, not with the editor (#410). While it loads,
// DialogLoading keeps the keys off the tab; one that fails to load says so
// (LazyDialog.tsx).
type MasterSaveReviewProps = Parameters<typeof import("@/components/MasterSaveReview").MasterSaveReview>[0];
const MasterSaveReview = lazy<ComponentType<MasterSaveReviewProps>>(() => import("@/components/MasterSaveReview").then(
  (m) => ({ default: m.MasterSaveReview }),
  (err: unknown) => ({
    default: ({ open, onCancel }: MasterSaveReviewProps) => (
      <DialogLoadFailed title={translate("Save Master")} what={translate("The Save Master review")} err={err}
        open={open} onOpenChange={(o) => { if (!o) onCancel(); }} />
    ),
  })));

export function MasterDialogs({ active, edits, missingMaster, masterSave, unit }: {
  active: boolean;
  edits: Pick<DocumentEdits, "doc" | "version">;
  missingMaster: OpenLabel["missingMaster"];
  masterSave: MasterSave;
  unit: LengthUnit;
}) {
  const t = useCachedT();
  const { doc: { master }, version } = edits;
  const { pendingSave, setPendingSave, settleReview, masterChangeList, writeMaster } = masterSave;
  return (
    <>
      <Dialog open={!!missingMaster} onOpenChange={(open) => !open && missingMaster?.choose(null)}>
        <DialogContent bar="lock" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("This label was made with a different master")}</DialogTitle>
            <DialogDescription>
              {t("Master “{{id}}”{{where}} isn’t in your library. Open the label on “{{current}}”, or locate its .master file.", { id: missingMaster?.id, where: missingMaster?.where, current: missingMaster?.current })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => missingMaster?.choose(null)}>{t("Cancel")}</Button>
            <Button variant="outline" onClick={() => missingMaster?.choose("locate")}>{t("Locate .master…")}</Button>
            <Button onClick={() => missingMaster?.choose("current")}>{t("Use “{{name}}”", { name: missingMaster?.current })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Gated on `active` like the Settings page and the inspector Sheet: a pending
          review stays with its tab (hidden while another tab is in front,
          back on return) so a confirm can only write the visible tab's master. */}
      {pendingSave && (
        <Suspense fallback={active ? <DialogLoading /> : null}>
          <MasterSaveReview open={active} as={pendingSave.as} changes={masterChangeList} unit={unit}
            target={master.variants.find((v) => v.id === version)?.name}
            onCancel={() => { settleReview(false); setPendingSave(null); }}
            onConfirm={(promote) => {
              const { as } = pendingSave;
              setPendingSave(null);
              writeMaster(as, promote);
            }} />
        </Suspense>
      )}
    </>
  );
}
