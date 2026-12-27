// InspectorSheet.tsx — the panel that shows the selected layer: beside its box
// on the label, or docked to an edge on a phone, and out of the way during a
// drag or while a guide is picked. What is in it is LayerInspector.tsx.
import { useMemo } from "react";
import { LayerContent } from "@/components/LayerContent";
import { LayerInspector } from "@/components/LayerInspector";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import type { FontFamilyId } from "@/fontCatalog";
import { hitBoxesFromLayout, selectionBounds } from "@/hittestLayers";
import { isTypingTarget } from "@/keys";
import { cn } from "@/lib/utils";
import { bindingPatch } from "@/model/edit";
import { formatPatch } from "@/model/multiEdit";
import { rowDraws } from "@/model/rows";
import type { RenderSettings } from "@/settings";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorPanels } from "@/useEditorPanels";
import type { useGuideAnchors } from "@/useGuideAnchors";
import type { LabelArt } from "@/useLabelArt";
import type { LayerEdits } from "@/useLayerEdits";
import type { LayerSelection } from "@/useLayerSelection";
import type { PreviewLayers } from "@/usePreviewLayers";
import type { PreviewView } from "@/usePreviewView";
import { useStableCallback } from "@/useStableCallback";
import type { useViewPrefs } from "@/useViewPrefs";

export function InspectorSheet({
  active, render, panels, edits, layerSelection, layerEdits, preview, prefs, art, fontFamily, anchors, previewLayers, drawBoxes,
  pastDie,
}: {
  active: boolean;
  render: Pick<RenderSettings, "bleedIn">;
  panels: Pick<EditorPanels, "phone" | "narrow" | "covered" | "settingsOpen">;
  edits: DocumentEdits;
  layerSelection: LayerSelection;
  layerEdits: LayerEdits;
  preview: PreviewView;
  prefs: ReturnType<typeof useViewPrefs>;
  art: LabelArt;
  fontFamily: FontFamilyId;
  anchors: ReturnType<typeof useGuideAnchors>;
  previewLayers: PreviewLayers["previewLayers"];
  drawBoxes: PreviewLayers["drawBoxes"];
  pastDie: PreviewLayers["pastDie"];
}) {
  const { phone, narrow, covered, settingsOpen } = panels;
  const { patch, patchMany, setContent } = edits;
  const {
    rows, errors, selected, inspected, clearSelection, inspectorSection, setInspectorSection, shownLayer, tabToLayer,
  } = layerSelection;
  const {
    isRaster, peersOf, patchShared, rowBoxes, onRemoveLayer, duplicateLayer, onUnbind, overridden, resetOverride,
  } = layerEdits;
  const { twoD, surface, show2d, previewPane, previewRef, liveView, panning, transforming, editingLayer } = preview;
  const { unit, moreTypography, setMoreTypography, morePosition, setMorePosition } = prefs;
  const { texture, mask, customImages, onTexture, onMask, onLayerImage, clearTexture, clearMask } = art;
  const { picker } = anchors;
  // The on-label toolbar or suggestions take the floating inspector's place.
  const inlineTools = editingLayer?.kind === "text" && (!editingLayer.input || !!surface);
  const inspectorHidden = !!picker || (!phone && (transforming || panning || inlineTools));
  const inspectorBox = useMemo(() => {
    if (phone || !drawBoxes || !selected.length || inspectorHidden) return;
    const layers = previewLayers.filter((l) => selected.includes(l.id));
    return selectionBounds(hitBoxesFromLayout(layers, drawBoxes));
    // hitBoxesFromLayout reads the bleed shift set by setLayoutBleed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, drawBoxes, selected, inspectorHidden, previewLayers, render.bleedIn]);
  const inspectorPage = useStableCallback(() => previewRef.current?.getPageElement() ?? null);
  return (
    /* One selection-driven Sheet: floating on desktop, docked on phones. Open
        while a layer is selected, closed (Esc, the inspector's close button
        or a click on the empty pasteboard) by clearing it. Non-modal and
        overlay-free so the preview and the Layers list stay clickable
        while inspecting. active gate: the
        sheet portals to document.body, escaping the shell's display:none. */
    <Sheet open={active && !!inspected && !settingsOpen} modal={false}
      // Only a deliberate close clears the selection — the sheet has no
      // backdrop, so every click in the list or on the canvas reports as
      // "outside-press", and honouring it wiped ⇧/⌘ selections.
      // Escape is deliberate only when nothing else claimed it: Base UI
      // listens on the document and ignores defaultPrevented, so Escape
      // that cancels a field's draft/suggestions or a canvas drag, or
      // finishes an on-canvas text edit, would otherwise also close this
      // and deselect.
      onOpenChange={(open, details) => {
        if (open) return;
        if (details.reason === "escape-key") {
          if (details.event.defaultPrevented || isTypingTarget(details.event.target)) details.cancel();
          else clearSelection();
        } else if (details.reason === "close-press") clearSelection();
      }}>
      <SheetContent side={phone ? (narrow ? "bottom" : "right") : "floating"}
        showOverlay={false} showCloseButton={false} inert={covered || inspectorHidden}
        // Opening follows a selection, so focus stays where the user
        // selected: Base UI's default would land in the rename box and
        // turn Backspace/arrows into text edits instead of delete/nudge.
        initialFocus={false}
        finalFocus={(closeType) => closeType === "keyboard"}
        // The dialog's name is the layer's, from LayerInspector's name box (#616).
        aria-labelledby={inspected ? `${inspected.layer.id}-name` : undefined}
        className={cn("gap-0 p-0", phone
          ? "z-30 overflow-y-auto border-l-0! bg-sidebar data-[side=right]:w-[300px] data-[side=right]:sm:max-w-none data-[side=bottom]:h-(--bottom-sheet-height)"
          : "group/inspector pointer-events-none w-max max-w-screen max-h-dvh bg-transparent shadow-none transition-opacity duration-100 motion-reduce:transition-none",
          inspectorHidden && "invisible")}>
        {inspected && (
          <LayerInspector key={inspected.layer.id} layer={inspected.layer} error={errors[inspected.layer.id]}
            anchor={phone ? undefined : {
              pane: previewPane, page: inspectorPage, liveView, surface, box: inspectorBox, layerId: inspected.layer.id,
            }}
            section={inspectorSection} onSection={setInspectorSection}
            unit={unit}
            more={{ typography: moreTypography, position: morePosition }}
            onMore={(section) => (section === "typography" ? setMoreTypography : setMorePosition)((open) => !open)}
            layerNames={rows.map((r) => ({ id: r.layer.id, name: r.layer.name }))}
            overridden={overridden}
            onChange={(p) => patchShared(inspected.layer, p)}
            onFormat={(key, mode) => patchMany(formatPatch(inspected.layer, peersOf(inspected.layer.id), key, mode))}
            onReset={resetOverride}
            onPickGuide={() => {
              if (!twoD) show2d("art");
              anchors.start();
            }}
            onResetGuide={anchors.resetSelected}
            onMatchGuide={anchors.matchSelected}
            onDetachGuide={anchors.detachSelected}
            onUnbind={() => onUnbind(inspected.layer.id)}
            onBind={(to, side) => {
              const box = rowBoxes()?.get(inspected.layer.id);
              if (box) patch(inspected.layer.id, bindingPatch(inspected.layer, to, side, box));
            }}
            onEditText={rowDraws(inspected) && inspected.layer.kind === "text"
              && (!inspected.layer.input || (inspected.layer.input === "number" && !inspected.layer.choices?.length))
              ? () => !!previewPane.current && !!previewRef.current?.editText(
                inspected.layer.id, previewPane.current.getBoundingClientRect())
              : undefined}
            content={<LayerContent layer={shownLayer(inspected.layer)} rows={rows} errors={errors}
              texture={texture} mask={mask} customImages={customImages}
              onTexture={onTexture} onMask={onMask} onLayerImage={onLayerImage}
              clearTexture={clearTexture} clearMask={clearMask} setContent={setContent} tabToLayer={tabToLayer} />}
            pastDie={pastDie.has(inspected.layer.id)}
            rasterArt={isRaster(inspected.layer)}
            fontFamily={fontFamily}
            others={peersOf(inspected.layer.id)}
            offVariant={inspected.variant && !inspected.variant.enabled ? inspected.variant.name : undefined}
            onRemove={() => onRemoveLayer(inspected.layer.id)}
            onDuplicateMask={() => duplicateLayer(inspected.layer.id)}
            showCloseButton />
        )}
      </SheetContent>
    </Sheet>
  );
}
