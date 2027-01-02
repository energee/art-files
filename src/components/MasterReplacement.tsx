import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import type { Master } from "@/model/layers";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

type Identity = Pick<Master, "id" | "name">;
type Replacement = { file: string; before: Identity; after: Identity };

function MasterReplacement({ file, before, after, finish }: Replacement & { finish: (replace: boolean) => void }) {
  const { t } = useTranslation();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) finish(false); }}>
      <DialogContent showCloseButton={false} initialFocus={cancel} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="min-w-0">
          <DialogTitle>{t("Replace a different master?")}</DialogTitle>
          <DialogDescription>{t("The master ID will change. Labels linked to this file may use the replacement when reopened. Cancel and choose a new file to keep both masters.")}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="pb-2 font-medium" dir="auto">{file}</p>
          <dl className="divide-y rounded-lg border px-3">
            {([[t("Before"), before], [t("After"), after]] as const).map(([caption, master]) => (
              <div key={master.id} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2 py-2">
                <dt className="text-muted-foreground">{caption}</dt>
                <dd><bdi>{master.name}</bdi><code className="block text-xs text-muted-foreground">{master.id}</code></dd>
              </div>
            ))}
          </dl>
        </div>
        <DialogFooter>
          <Button ref={cancel} variant="outline" onClick={() => finish(false)}>{t("Cancel")}</Button>
          <Button variant="destructive" onClick={() => finish(true)}>{t("Replace master")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Only one save turn can be waiting. Closing the tab, hiding it or opening
 * another document must also release a pending close/quit save. */
export function useMasterReplacement(active: boolean) {
  const [review, setReview] = useState<Replacement | null>(null);
  const pending = useRef<((replace: boolean) => void) | null>(null);
  const available = useRef(active);
  function finish(replace: boolean) {
    pending.current?.(replace);
    pending.current = null;
    setReview(null);
  }
  useEffect(() => {
    available.current = active;
    if (!active) setReview(null);
    return () => {
      available.current = false;
      pending.current?.(false);
      pending.current = null;
    };
  }, [active]);
  function confirm(next: Replacement) {
    return new Promise<boolean>((resolve) => {
      if (!available.current) return resolve(false);
      pending.current = resolve;
      setReview(next);
    });
  }
  return { confirm, cancel: () => finish(false), dialog: active && review && <MasterReplacement {...review} finish={finish} /> };
}
