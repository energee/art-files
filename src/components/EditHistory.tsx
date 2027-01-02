import { useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { describeEdit } from "@/editHistory";
import { useCachedT } from "@/i18n";
import type { Doc } from "@/model/edit";

export function EditHistory({ past, doc, future, onJump, onClose }: {
  past: Doc[];
  doc: Doc;
  future: Doc[];
  onJump: (index: number) => void;
  onClose: () => void;
}) {
  const t = useCachedT();
  const current = useRef<HTMLButtonElement>(null);
  const descriptions = useMemo(() => {
    const states = [...past, doc, ...future];
    return states.map((state, index) => index === 0 ? t("Oldest available state") : describeEdit(states[index - 1], state));
  }, [past, doc, future, t]);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent initialFocus={current} className="flex max-h-[85dvh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("Edit history")}</DialogTitle>
          <DialogDescription>{t("Choose a state to return to it. A new edit replaces later states. Up to 100 editing steps are kept for this tab.")}</DialogDescription>
        </DialogHeader>
        <ol aria-label={t("Editing states")} className="flex min-h-0 flex-col gap-1 overflow-y-auto">
          {descriptions.map((description, index) => (
            <li key={index}>
              <Button ref={index === past.length ? current : undefined}
                variant={index === past.length ? "secondary" : "ghost"}
                className="h-auto min-h-10 w-full justify-start whitespace-normal py-2 text-left"
                aria-current={index === past.length ? "step" : undefined}
                onClick={() => { if (index !== past.length) onJump(index); }}>
                <span className="shrink-0 tabular-nums text-muted-foreground">{index + 1}.</span>
                <span className="min-w-0 break-words">{description}
                  {index === past.length && <span className="block text-xs text-muted-foreground">{t("Current state")}</span>}
                </span>
              </Button>
            </li>
          ))}
        </ol>
        <DialogFooter>
          <Button variant="outline" disabled={!past.length} onClick={() => onJump(past.length - 1)}>{t("Undo")}</Button>
          <Button variant="outline" disabled={!future.length} onClick={() => onJump(past.length + 1)}>{t("Redo")}</Button>
          <DialogClose render={<Button variant="outline" />}>{t("Close")}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
