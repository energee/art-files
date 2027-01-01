// useEditorCommands.ts — every command the editor has, once: its name, its key,
// when it is greyed out, what it does, and which are checked. The menu bar
// (AppMenu), the ⌘K palette (CommandMenu), the status bar and the key listeners
// (useEditorKeys.ts) all read this one table.
import { type RefObject, useRef } from "react";
import type { Command } from "@/components/CommandMenu";
import { openGuide } from "@/guide";
import { useCachedT } from "@/i18n";
import { commitFieldDraft } from "@/keys";
import { isPage } from "@/model/multiEdit";
import { rowDraws } from "@/model/rows";
import type { RenderSettings } from "@/settings";
import { useTheme } from "@/theme";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorPanels } from "@/useEditorPanels";
import type { LabelExport } from "@/useExport";
import type { LabelPersistence } from "@/useLabelPersistence";
import type { LabelProblems } from "@/useLabelProblems";
import type { LayerEdits } from "@/useLayerEdits";
import type { LayerSelection } from "@/useLayerSelection";
import type { MasterSave } from "@/useMasterSave";
import type { PreviewView } from "@/usePreviewView";
import type { useViewPrefs } from "@/useViewPrefs";
import { ZOOM_FACTOR } from "@/useZoomPan";

export function useEditorCommands({
  onNewTab, onCloseTab, onOpenProject, render, onRenderChange, activeRef, edits, layerSelection, layerEdits, panels, preview,
  prefs, guardExport, exporter, masterDirty, openMasterPicker, masterSave, persistence,
}: {
  /** The first five are DocumentEditor's props. */
  onNewTab: () => void;
  onCloseTab: () => void;
  onOpenProject: () => void;
  render: RenderSettings;
  onRenderChange: (render: RenderSettings) => void;
  activeRef: RefObject<boolean>;
  edits: DocumentEdits;
  layerSelection: LayerSelection;
  layerEdits: LayerEdits;
  panels: EditorPanels;
  preview: PreviewView;
  prefs: ReturnType<typeof useViewPrefs>;
  guardExport: LabelProblems["guardExport"];
  exporter: LabelExport;
  masterDirty: boolean;
  openMasterPicker: () => Promise<void>;
  masterSave: Pick<MasterSave, "requestMasterSave" | "saveLabel">;
  persistence: Pick<LabelPersistence, "filePath" | "saveProject">;
}) {
  const t = useCachedT();
  const { dirty, undo, redo, canUndo, canRedo, mutating } = edits;
  const { selected, inspected, removable, renameSelected } = layerSelection;
  const { onAddLayer, duplicateLayer, onRemoveLayer, patchShared, onNewVariant } = layerEdits;
  const { settingsOpen, setSettingsOpen, sidebarOpen, setSidebarOpen } = panels;
  const { viewMode, setViewMode, twoD, view, show2d, cans, setCans, zoomTo } = preview;
  const { showRulers, setShowRulers, showGuides, setShowGuides, unit, setUnit } = prefs;
  const { exporting, buildFull, exportPdfPlate, exportPsd, exportAi } = exporter;
  const { requestMasterSave, saveLabel } = masterSave;
  const { filePath, saveProject } = persistence;
  const [theme, setTheme] = useTheme();
  const exportBusy = exporting !== null;
  /** Every command the app exposes, once. The palette and AppMenu read this
   *  list, while the key listener dispatches off `key`. A ⌘ key here fires
   *  even inside a text field, so never bind one a field needs (A/C/V/X/Z). */
  const commands: Command[] = [
    { id: "tab-new", label: t("New Tab"), key: "n", mods: "⌘", run: onNewTab },
    { id: "tab-close", label: t("Close Tab"), key: "w", mods: "⌘", run: onCloseTab },
    { id: "project-open", label: t("Open Label…"), key: "o", mods: "⌘", run: onOpenProject },
    { id: "project-save", label: t("Save Label"), key: "s", mods: "⌘",
      disabled: !dirty, run: () => void saveProject() },
    { id: "project-save-as", label: t("Save Label As…"), key: "s", mods: "⇧⌘",
      run: () => void saveProject(true) },
    { id: "master-open", label: t("Open Master…"), run: () => void openMasterPicker() },
    // Names the version it writes into, like the picker's button (saveLabel).
    { id: "master-save", label: saveLabel, disabled: !masterDirty,
      run: () => requestMasterSave(false) },
    { id: "master-save-as", label: t("Save Master As…"), run: () => requestMasterSave(true) },
    // The first export in a tab asks where (beside its .label); later ones
    // rewrite those files silently, and the As… commands ask again.
    // They don't wait for the preview: the builds load their own fonts and art.
    // They grey out only while an export runs; on a blocked label they stay
    // enabled and guardExport explains why nothing was built.
    // Settings → Export as (Art + mask) decides what ⌘E / ⇧⌘E save: one PDF / PSD
    // with White Ink inside, or the art + mask pairs.
    ...(render.twoFilePdfExport ? [
      { id: "export-both", label: t("Export PDFs"), key: "e", mods: "⌘" as const,
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath }, "pair")) },
      { id: "export-both-as", label: t("Export PDFs As…"),
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath, ask: true }, "pair")) },
      { id: "export-art", label: t("Export Label PDF"),
        disabled: exportBusy, run: guardExport(() => void exportPdfPlate("art", { labelPath: filePath })) },
      { id: "export-mask", label: t("Export Mask PDF"),
        disabled: exportBusy, run: guardExport(() => void exportPdfPlate("mask", { labelPath: filePath })) },
      { id: "export-psds", label: t("Export PSDs"), key: "e", mods: "⇧⌘" as const,
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath }, "pair")) },
      { id: "export-psds-as", label: t("Export PSDs As…"),
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath, ask: true }, "pair")) },
    ] : [
      { id: "export-pdf", label: t("Export PDF"), key: "e", mods: "⌘" as const,
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath })) },
      { id: "export-pdf-as", label: t("Export PDF As…"),
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath, ask: true })) },
      { id: "export-psd", label: t("Export PSD"), key: "e", mods: "⇧⌘" as const,
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath })) },
      { id: "export-psd-as", label: t("Export PSD As…"),
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath, ask: true })) },
    ]),
    { id: "export-ai", label: t("Export Illustrator (.ai)"),
      disabled: exportBusy, run: guardExport(() => void exportAi({ labelPath: filePath })) },
    { id: "export-ai-as", label: t("Export Illustrator (.ai) As…"),
      disabled: exportBusy, run: guardExport(() => void exportAi({ labelPath: filePath, ask: true })) },
    { id: "pdf-cmyk", label: t("Use CMYK for PDFs"),
      run: () => onRenderChange({ ...render, cmykPdf: !render.cmykPdf }) },
    { id: "undo", label: t("Undo"), shortcut: "⌘Z", disabled: !canUndo, run: mutating(undo) },
    { id: "redo", label: t("Redo"), shortcut: "⇧⌘Z", disabled: !canRedo, run: mutating(redo) },
    { id: "variant-new", label: t("New Variant"), run: onNewVariant },
    { id: "layer-add-text", label: t("Add Text Layer"), run: () => onAddLayer("text") },
    { id: "layer-add-image", label: t("Add Image Layer"), run: () => onAddLayer("image") },
    { id: "layer-add-mask", label: t("Add Mask Layer"), run: () => onAddLayer("mask") },
    { id: "layer-add-barcode", label: t("Add Barcode Layer"), run: () => onAddLayer("barcode") },
    { id: "layer-add-qr", label: t("Add QR Layer"), run: () => onAddLayer("qr") },
    { id: "layer-rename", label: t("Rename"), key: "r", mods: "⌘",
      disabled: settingsOpen || selected.length !== 1 || !inspected,
      run: () => {
        setSidebarOpen(true);
        // Let the menu or palette restore focus before opening the name field.
        requestAnimationFrame(() => { if (activeRef.current) renameSelected.current?.(); });
      } },
    { id: "layer-duplicate", label: t("Duplicate Layer"), key: "d", mods: "⌘",
      disabled: selected.length !== 1 || !inspected || isPage(inspected.layer),
      run: () => duplicateLayer(selected[0]) },
    { id: "layer-visibility", label: inspected && !rowDraws(inspected) ? t("Show") : t("Hide"),
      key: "h", mods: "⇧⌘", disabled: settingsOpen || !inspected,
      run: () => { if (inspected) patchShared(inspected.layer, { enabled: !rowDraws(inspected) }); } },
    { id: "layer-lock", label: inspected?.layer.locked ? t("Unlock") : t("Lock"),
      key: "l", mods: "⇧⌘", disabled: settingsOpen || !inspected || isPage(inspected.layer),
      run: () => { if (inspected) patchShared(inspected.layer, { locked: !inspected.layer.locked }); } },
    // Delete/Backspace reach this through their own listener (useEditorKeys.ts),
    // which stands aside in text fields; the shortcut here is display-only.
    { id: "layer-remove", label: t("Remove Layer"), shortcut: "⌫", disabled: !removable,
      run: () => onRemoveLayer(selected[selected.length - 1]) },
    { id: "settings", label: t("Settings…"), key: ",", mods: "⌘", run: () => setSettingsOpen((open) => !open) },
    { id: "view-label", label: t("Label"), key: "1", run: () => show2d("art") },
    { id: "view-mask", label: t("Mask"), key: "2", run: () => show2d("mask") },
    { id: "view-rendered", label: t("Rendered"), key: "3", run: () => setViewMode("rendered") },
    { id: "view-can", label: t("Can"), key: "4", run: () => setViewMode("can") },
    { id: "view-one-can", label: t("One Can"), disabled: viewMode !== "can", run: () => setCans(1) },
    { id: "view-four-pack", label: t("Four-Pack"), disabled: viewMode !== "can", run: () => setCans(4) },
    // ⌘B is display-only: SidebarProvider's own listener handles the key.
    { id: "layers", label: t("Layers"), shortcut: "⌘B", run: () => setSidebarOpen((open) => !open) },
    { id: "rulers", label: t("Rulers"), key: "r",
      disabled: !twoD, run: () => setShowRulers((shown) => !shown) },
    { id: "guides", label: t("Guides"), key: "g",
      run: () => setShowGuides((shown) => !shown) },
    // Zoom about the pane centre (the 3D views dolly their camera).
    { id: "zoom-in", label: t("Zoom In"), key: "=", mods: "⌘", run: () => zoomTo((z) => z * ZOOM_FACTOR) },
    { id: "zoom-out", label: t("Zoom Out"), key: "-", mods: "⌘", run: () => zoomTo((z) => z / ZOOM_FACTOR) },
    { id: "zoom-fit", label: t("Zoom to Fit"), key: "0", mods: "⌘", run: () => zoomTo(() => 1) },
    { id: "unit-in", label: t("Inches"), run: () => setUnit("in") },
    { id: "unit-mm", label: t("Millimetres"), run: () => setUnit("mm") },
    { id: "unit-pt", label: t("Points"), run: () => setUnit("pt") },
    { id: "unit-px", label: t("Pixels"), run: () => setUnit("px") },
    { id: "theme-system", label: t("System"), run: () => setTheme("system") },
    { id: "theme-light", label: t("Light"), run: () => setTheme("light") },
    { id: "theme-dark", label: t("Dark"), run: () => setTheme("dark") },
    { id: "help-guide", label: t("Captiva Guide"), run: () => void openGuide() },
  ];
  /** The check rows' state, for the menus and the palette alike. */
  const checked = {
    "pdf-cmyk": render.cmykPdf,
    "view-label": view === "label",
    "view-mask": view === "mask",
    "view-can": view === "can",
    "view-rendered": view === "rendered",
    "view-one-can": cans === 1,
    "view-four-pack": cans === 4,
    layers: sidebarOpen,
    rulers: showRulers,
    guides: showGuides,
    "unit-in": unit === "in",
    "unit-mm": unit === "mm",
    "unit-pt": unit === "pt",
    "unit-px": unit === "px",
    "theme-system": theme === "system",
    "theme-light": theme === "light",
    "theme-dark": theme === "dark",
  };
  const index = Object.fromEntries(commands.map((c) => [c.id, c])) as Record<string, Command>;
  const byId = (id: string): Command => {
    const c = index[id];
    if (!c) throw new Error(`Unknown command: ${id}`);
    return c;
  };
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  /** Run command `id` the way its ⌘ key does: commit the focused field's
   *  held typing, then look the command up again, since the commit can
   *  change what it acts on and whether it is enabled. */
  const runAfterDraft = (id: string) => {
    commitFieldDraft();
    const cmd = commandsRef.current.find((c) => c.id === id);
    if (cmd && !cmd.disabled) cmd.run();
  };
  // A cancelled pair's warning offers Export again. It runs the menu's own
  // Export … As… command, so the label as it is now applies, and so does the
  // gate: no second export while one runs, and a blocked label shows the
  // "Can't export yet" toast (guardExport) instead of building. If two-file
  // export has been switched off since the warning, the pair command is gone
  // and the format's single-file As… command stands in.
  const exportAgain = (format: "pdf" | "psd") => {
    const ids = format === "pdf" ? ["export-both-as", "export-pdf-as"] : ["export-psds-as", "export-psd-as"];
    const command = ids.map((id) => commandsRef.current.find((c) => c.id === id)).find(Boolean);
    if (command && !command.disabled) command.run();
  };
  return { commands, checked, commandsRef, byId, runAfterDraft, exportAgain };
}
export type EditorCommands = ReturnType<typeof useEditorCommands>;
