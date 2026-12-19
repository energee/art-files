import { useRef } from "react";
import { useTranslation } from "@/i18n";
import type { Recoverable } from "@/recovery";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";

export function RecoveryDialog({ snapshots, onLater, onRestore, onDiscard }: {
  snapshots: Recoverable[];
  onLater: () => void;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  const { t, i18n } = useTranslation();
  const restore = useRef<HTMLButtonElement>(null);
  const single = snapshots.length === 1;
  const discard = single ? t("Discard") : t("Discard All");
  const day = new Date();
  const today = day.toDateString();
  day.setDate(day.getDate() - 1);
  const yesterday = day.toDateString();
  const clock = new Intl.DateTimeFormat(i18n.resolvedLanguage, { timeStyle: "short" });

  function timestamp(savedAt: number) {
    const date = new Date(savedAt);
    const localDay = date.toDateString();
    const label = localDay === today ? t("Today, {{time}}", { time: clock.format(date) })
      : localDay === yesterday ? t("Yesterday, {{time}}", { time: clock.format(date) })
      : date.toLocaleString(i18n.resolvedLanguage, { dateStyle: "medium", timeStyle: "short" });
    return <time className="whitespace-nowrap text-muted-foreground" dateTime={date.toISOString()}>{label}</time>;
  }

  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && onLater()}>
      <DialogContent showCloseButton={false} initialFocus={restore}
        className="max-h-[90dvh] gap-5 overflow-y-auto p-6 sm:max-w-lg">
        <DialogHeader className="min-w-0 gap-3">
          <DialogTitle>{t("Restore unsaved changes?")}</DialogTitle>
          {single ? (
            <DialogDescription className="[overflow-wrap:anywhere]">
              {snapshots[0].name} · {timestamp(snapshots[0].savedAt)}
            </DialogDescription>
          ) : (
            <DialogDescription render={<ul />} className="max-h-[45dvh] divide-y overflow-y-auto text-foreground">
              {snapshots.map(({ key, name, savedAt }) => (
                <li key={key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                  {timestamp(savedAt)}
                </li>
              ))}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter className="m-0 flex-row flex-wrap items-center border-0 bg-transparent p-0">
          <Dialog>
            <DialogTrigger render={<Button variant="ghost" className="-ml-2.5 mr-auto text-muted-foreground" />}>
              {discard}
            </DialogTrigger>
            <DialogContent showCloseButton={false}>
              <DialogHeader>
                <DialogTitle>{t("Discard unsaved changes?")}</DialogTitle>
                <DialogDescription>{t("The recovery copies will be deleted. This cannot be undone.")}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>{t("Cancel")}</DialogClose>
                <Button variant="destructive" onClick={onDiscard}>{discard}</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Button variant="ghost" onClick={onLater}>{t("Later")}</Button>
          <Button ref={restore} className="bg-foreground px-5 text-background hover:bg-foreground/90 focus-visible:border-foreground focus-visible:ring-foreground/20" onClick={onRestore}>
            {single ? t("Restore") : t("Restore All")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
