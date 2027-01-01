// usePreviewLayers.ts — what the preview draws: the label's layers with the
// guide being placed and the text being typed already in them, every layer's
// box, and which layers run past the label edge.
import { useMemo } from "react";
import { useCachedT } from "@/i18n";
import { guideLines } from "@/model/convert";
import type { Doc } from "@/model/edit";
import type { Layer } from "@/model/layers";
import { withStoredValue } from "@/model/resolveLayers";
import { layerBoxes, outsideGuides } from "@/planLayers";
import type { useGuideAnchors } from "@/useGuideAnchors";
import type { LayerSelection } from "@/useLayerSelection";
import type { PreviewView } from "@/usePreviewView";
import type { RenderSource } from "@/useRenderSource";

export function usePreviewLayers({ doc, errors, preview, anchors, settledLayers, canvasAssets }: {
  doc: Doc;
  errors: LayerSelection["errors"];
  preview: Pick<PreviewView, "editSession" | "domInk">;
  anchors: Pick<ReturnType<typeof useGuideAnchors>, "previewLayers">;
  /** The layers that draw, each QR at its last settled value (useSettledQr). */
  settledLayers: Layer[];
  /** The loaded assets layers are measured with; null until they load. */
  canvasAssets: RenderSource["canvasAssets"];
}) {
  const t = useCachedT();
  const { master, label } = doc;
  const { editSession, domInk } = preview;
  // The plates and lit material show the actual draft, even an incomplete number.
  // Never substitute a placeholder under the caret or change export inputs.
  const previewLayers = useMemo(() => {
    if (domInk || !editSession) return anchors.previewLayers;
    return anchors.previewLayers.map(layer => {
      if (layer.id !== editSession || layer.kind !== "text") return layer;
      const stored = label.values[editSession];
      const draft = errors[editSession] && stored !== undefined ? withStoredValue(layer, stored) : layer;
      return { ...draft, placeholder: undefined };
    });
  }, [anchors.previewLayers, editSession, domInk, errors, label.values]);
  /** Every layer's resolved box for the current draw list — one full place
   *  pass per draw-list change, shared so a gesture's moves pay for none.
   *  Positions are live; only a QR's payload lags (useSettledQr). */
  const drawBoxes = useMemo(() => canvasAssets
    ? layerBoxes(previewLayers, canvasAssets.m, canvasAssets.planAssets)
    : undefined, [canvasAssets, previewLayers]);
  /** Layers drawn past the die (#607): dotted in Layers like an invalid value,
   *  with a line in the inspector, but they do NOT block export. */
  const pastDie = useMemo(() => {
    // A guide preview moves only the drawing; the warning describes the
    // document, so it measures the committed layers while one is showing.
    const boxes = previewLayers === settledLayers ? drawBoxes
      : canvasAssets && layerBoxes(settledLayers, canvasAssets.m, canvasAssets.planAssets);
    return boxes
      ? outsideGuides(boxes,
        guideLines({ physical: master.physical, guides: { left: null, center: null, right: null, top: null, bottom: null } }))
      : new Set<string>();
  }, [drawBoxes, previewLayers, settledLayers, canvasAssets, master.physical]);
  const invalidLayers = useMemo(() => new Map(Object.entries(errors)), [errors]);
  // Keyed on the ids, not the Set: pastDie is rebuilt on every keystroke, and a
  // new Map each time would re-render the memoized LayerList per key (#605).
  const pastDieKey = [...pastDie].join("\0");
  const flaggedLayers = useMemo(() => pastDieKey
    ? new Map([...pastDieKey.split("\0").map((id) => [id, t("Runs past the label edge")] as const), ...invalidLayers])
    : invalidLayers, [pastDieKey, invalidLayers, t]);
  return { previewLayers, drawBoxes, pastDie, flaggedLayers };
}
export type PreviewLayers = ReturnType<typeof usePreviewLayers>;
