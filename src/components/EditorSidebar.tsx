// EditorSidebar.tsx — the left panel: the master picker and the Layers list,
// or the Settings page's groups while that page is up.
import { useState } from "react";
import { LayerList } from "@/components/LayerList";
import { MasterPicker } from "@/components/MasterPicker";
import { SettingsNav } from "@/components/SettingsNav";
import { Sidebar, SidebarContent } from "@/components/ui/sidebar";
import { clearLabelOverride, isLabelOnly, moveLayersIn } from "@/model/edit";
import type { AddLayerKind } from "@/model/layers";
import { gestureIds, resolveSelect, type Selection, type SelectMods } from "@/selection";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorPanels } from "@/useEditorPanels";
import type { LayerEdits } from "@/useLayerEdits";
import type { LayerSelection } from "@/useLayerSelection";
import type { MasterFile } from "@/useMasterFile";
import type { MasterLibrary } from "@/useMasterLibrary";
import type { MasterSave } from "@/useMasterSave";
import type { PreviewLayers } from "@/usePreviewLayers";
import type { PreviewView } from "@/usePreviewView";
import { useStableCallback } from "@/useStableCallback";

export function EditorSidebar({
  active, edits, layerSelection, layerEdits, panels, layerHover, templateMoved, masters, masterSave, flaggedLayers,
}: {
  active: boolean;
  edits: DocumentEdits;
  layerSelection: LayerSelection;
  layerEdits: LayerEdits;
  panels: EditorPanels;
  layerHover: PreviewView["layerHover"];
  templateMoved: MasterFile["templateMoved"];
  masters: MasterLibrary;
  masterSave: Pick<MasterSave, "requestMasterSave" | "saveLabel">;
  /** Layer id → why the Layers list marks that layer with a dot. */
  flaggedLayers: PreviewLayers["flaggedLayers"];
}) {
  const { doc: { master }, version, edit, editLabel, patch } = edits;
  const {
    rows, rowById, selection, setSelection, selected, removable, clearSelection, listOrder, pick, editContent, renameSelected,
  } = layerSelection;
  const {
    onAddLayer, duplicateLayer, onRemoveLayer, patchShared, switchVersion, onNewVariant, onRenameVersion, onRemoveVersion,
  } = layerEdits;
  const { phone, sidebarOpen, closeLayers, layersToggle, settingsOpen, setSettingsOpen } = panels;
  const { library, resolveLibraryMaster, pickLibraryMaster, forgetLibraryMaster } = masters;
  const { requestMasterSave, saveLabel } = masterSave;
  /** Selection mode (LayerList): row taps toggle. It holds the selection the
   *  list last made in the mode, so anything else that sets the selection (a
   *  canvas pick, Add layer, Remove) ends it; so do no live layer selected
   *  and Layers closing. A later tap on a row then picks one layer again. */
  const [modeSelection, setModeSelection] = useState<Selection | null>(null);
  const selecting = modeSelection === selection && removable && sidebarOpen;
  if (modeSelection && !selecting) setModeSelection(null);

  // Stable identities, so a keystroke doesn't re-render the memoized
  // LayerList (#605).
  // In selection mode the list's own picks keep the mode on (modeSelection).
  const listSelect = useStableCallback((id: string, mods: SelectMods) => {
    if (!selecting) { pick(id, mods); return; }
    const next = resolveSelect(selection, id, mods, listOrder());
    setSelection(next);
    setModeSelection(next);
  });
  const listEditContent = useStableCallback((id: string) => {
    if (phone) closeLayers();
    editContent(id);
  });
  // Show and lock on a selected row act on the whole selection, as its
  // drag, reorder and Delete do.
  const listToggle = useStableCallback((id: string, prop: "enabled" | "locked", value: boolean) => {
    const row = rowById.get(id);
    if (row) patchShared(row.layer, { [prop]: value });
  });
  const listRename = useStableCallback((id: string, name: string) => patch(id, { name }));
  const listReorder = useStableCallback((id: string, delta: number) =>
    edit((d) => moveLayersIn(d, gestureIds(selected, id), id, delta)));
  // On a phone a new layer opens its inspector, which Layers would cover.
  const listAdd = useStableCallback((kind: AddLayerKind) => {
    onAddLayer(kind);
    if (phone) closeLayers();
  });
  const listRemove = useStableCallback(onRemoveLayer);
  const listStartSelecting = useStableCallback(() => setModeSelection(selection));
  /** The row menu's Reset to Master: drops this label's design overrides on
   *  the layer and the rest of the selection, as one undo step. Content
   *  (label.values) stays. A label-only layer is skipped: its override is its
   *  only definition, so clearing it would delete the layer. */
  const listReset = useStableCallback((id: string) =>
    editLabel((l) => gestureIds(selected, id).reduce((next, k) =>
      next.overrides?.[k] && !isLabelOnly(master, next, k) ? clearLabelOverride(next, k) : next, l)));
  return (
    <Sidebar overlay={phone}>
      {/* macOS overlay title bar (src/titlebar.ts): the traffic lights sit
          in the sidebar's top corner, so its content starts below this
          strip, which drags the window. Header height, so the first row
          lines up with the tab strip. Hidden everywhere else. */}
      <div data-tauri-drag-region className="hidden h-10 shrink-0 titlebar:block" />
      {/* Click on empty sidebar space deselects, except in selection
          mode, where a finger that misses a row must not lose a
          selection built tap by tap. React bubbles a PORTALED menu's
          click (Add layer, the master picker) through here too, so only
          a target really inside the sidebar counts. */}
      {/* The Settings page takes the sidebar for its groups. */}
      {settingsOpen ? <SidebarContent><SettingsNav onBack={() => setSettingsOpen(false)} /></SidebarContent> : <SidebarContent onClick={(event) => {
        const target = event.target;
        if (!(target instanceof Element && event.currentTarget.contains(target))) return;
        if (!selecting && !target.closest('[data-layer-id], button, a, input, [role="button"], [role="combobox"], [contenteditable="true"]')) clearSelection();
        // Picking a layer on a phone uncovers the preview. Here, not in
        // onSelect: that also runs on a long-press, which opens the row menu.
        // A modifier click is building a multi-selection, so Layers stays.
        // So does any row tap in selection mode.
        if (phone && !selecting && target.closest("[data-layer-id]") && !(event.shiftKey || event.metaKey || event.ctrlKey)) closeLayers();
      }}>
        {/* The master picker, then the ONE Layers list (spec: UI). */}
        <MasterPicker master={master}
          library={library} resolve={resolveLibraryMaster}
          onMaster={pickLibraryMaster} onNewVariant={onNewVariant}
          onRenameVersion={onRenameVersion} onRemoveVersion={onRemoveVersion}
          onSaveMaster={() => requestMasterSave(false)} saveLabel={saveLabel} templateMoved={templateMoved}
          onForget={forgetLibraryMaster}
          version={version} onVersion={switchVersion} />
        <LayerList rows={rows} selected={selected} hover={active ? layerHover : undefined}
          onSelect={listSelect}
          onEditContent={listEditContent}
          onToggle={listToggle}
          onRename={listRename} renameSelected={renameSelected} onDuplicate={duplicateLayer}
          onReorder={listReorder}
          onAdd={listAdd} addFocus={phone ? layersToggle : undefined} onRemove={listRemove} invalid={flaggedLayers}
          onReset={listReset}
          selecting={selecting} onStartSelecting={listStartSelecting}
          />
      </SidebarContent>}
    </Sidebar>
  );
}
