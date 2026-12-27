// EditorHeader.tsx — the row above the label: the Layers toggle, the menu bar,
// a phone's Undo and Redo, and the updater's note. Also the hidden file input
// behind Open Master, for a browser with no file picker of its own.
import { useMemo } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { AppMenu } from "@/components/AppMenu";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useCachedT } from "@/i18n";
import { shortcutLabel } from "@/keys";
import { readArchiveFile } from "@/labelfile";
import { cn, errMsg } from "@/lib/utils";
import { MASTER_EXT } from "@/model/files";
import { notify } from "@/notify";
import { overlayTitlebar } from "@/titlebar";
import type { EditorCommands } from "@/useEditorCommands";
import type { EditorPanels } from "@/useEditorPanels";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelProblems } from "@/useLabelProblems";
import type { MasterLibrary } from "@/useMasterLibrary";
import { COARSE, useMedia } from "@/usePhoneLayout";
import { useStableCallback } from "@/useStableCallback";

export function EditorHeader({
  active, panels, commandTable, problems, masters, toasts, onCheckForUpdates, updateInstalled, updateStatusHost,
}: {
  active: boolean;
  panels: Pick<EditorPanels, "phone" | "narrow" | "covered" | "layersToggle">;
  commandTable: EditorCommands;
  problems: Pick<LabelProblems, "blocked" | "blockedWhy">;
  masters: Pick<MasterLibrary, "masterInput" | "openMasterBytes">;
  toasts: EditorToasts;
  /** The last three are DocumentEditor's props. */
  onCheckForUpdates: () => void;
  updateInstalled?: boolean;
  updateStatusHost?: (el: HTMLDivElement | null) => void;
}) {
  const t = useCachedT();
  const { phone, narrow, covered, layersToggle } = panels;
  const { commands, checked, commandsRef, byId, runAfterDraft } = commandTable;
  const { blocked, blockedWhy } = problems;
  const { masterInput, openMasterBytes } = masters;
  const { toastId, reportLoadError } = toasts;
  const coarse = useMedia(COARSE);
  const menuError = useStableCallback((text: string, source?: "quit") =>
    notify.error(text, { id: toastId(source === "quit" ? "native-quit" : "native-menu") }));
  // The menubar's commands and check states change only when a row would:
  // JSON drops `run`, and each copy's run calls the latest one.
  const menuSignature = JSON.stringify([commands, checked]);
  const menuCommands = useMemo(() => commands.map((c) => ({
    ...c, run: () => commandsRef.current.find((latest) => latest.id === c.id)!.run(),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- menuSignature is commands minus run
  })), [menuSignature]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- menuSignature includes checked
  const menuChecked = useMemo(() => checked, [menuSignature]);
  return (
    /* macOS overlay title bar (src/titlebar.ts): the header is the window's
        drag region (a bare attribute: only its own surface drags, its
        buttons click) and keeps its height while the Layers toggle leaves
        its flow. The toggle sits at a fixed spot right of the traffic
        lights (their 69px extent plus the 9px they sit in from the edge,
        6px down to centre the glyph on their 16px midline), so it neither
        moves with the sidebar nor sits under them. Anything else the
        header gains starts at its own left edge, under the lights while
        the sidebar is collapsed. Its 57px height on a phone's touch
        screen is restated by hand as BELOW_HEADER
        (src/components/ui/sonner.tsx), which starts the toasts below it:
        change one, change the other. */
    <header data-tauri-drag-region={overlayTitlebar() ? "" : undefined}
      className="flex items-center gap-3 bg-sidebar text-sidebar-foreground px-3 py-2 titlebar:h-10">
      <SidebarTrigger ref={layersToggle} className="size-6 titlebar:fixed titlebar:top-[6px] titlebar:left-24 titlebar:z-20"
        title={t("Layers ({{shortcut}})", { shortcut: shortcutLabel("⌘B") })} aria-label={t("Layers")} />
      {/* Only the active tab renders the menu: under Tauri AppMenu
          installs the one native application menu, a singleton. */}
      {active && <div className="contents" inert={covered}>
        <AppMenu actions={menuCommands}
          onNativeError={menuError}
          onCheckForUpdates={onCheckForUpdates} updateInstalled={!!updateInstalled} checked={menuChecked} />
      </div>}
      {/* The blocked-export reason's announcement, mounted before the
          label is blocked so a screen reader hears it appear. The visible
          explanation is the toast an export attempt shows. */}
      <span role="status" data-export-blocked-status className="sr-only">
        {blocked ? t("Export blocked: {{reason}}", { reason: blockedWhy }) : ""}
      </span>
      {/* Open Master's fallback — see masterInput/openMasterPicker. No
          `accept` on a touch screen, where a phone's picker can grey out a
          custom extension; the open refuses a wrong file. */}
      <input ref={masterInput} type="file" accept={coarse ? undefined : MASTER_EXT} hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          void readArchiveFile(f).then((bytes) => openMasterBytes(bytes, f.name, {}))
            .catch((err) => reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) })));
        }} />
      {/* A phone has no keyboard for ⌘Z: Undo and Redo get buttons. At
          the right end only when upright: sideways, the right-hand
          inspector would cover them. Like the ⌘ commands they land a
          field's held typing first and then run the command as it stands
          after that (runAfterDraft). */}
      {phone && (
        <div className={cn("flex items-center gap-1", narrow && "ml-auto")} inert={covered}>
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={byId("undo").label}
            disabled={byId("undo").disabled} onClick={() => runAfterDraft("undo")}>
            <Undo2 />
          </Button>
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={byId("redo").label}
            disabled={byId("redo").disabled} onClick={() => runAfterDraft("redo")}>
            <Redo2 />
          </Button>
        </div>
      )}
      {active && <div ref={updateStatusHost} inert={covered} className="ml-auto flex shrink-0 items-center empty:hidden" />}
    </header>
  );
}
