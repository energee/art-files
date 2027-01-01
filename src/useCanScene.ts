// useCanScene.ts — the 3D scene behind Rendered and Can: loading its code,
// getting it ready early when a view button is hovered or the editor is idle,
// and covering its first frame. The scene itself is three/canScene.ts;
// components/CanView.tsx mounts it.
import { type ComponentPropsWithRef, useEffect, useMemo, useRef, useState } from "react";
import { t as translate } from "@/i18n";
import { errMsg } from "@/lib/utils";
import type { Doc } from "@/model/edit";
import type { Layer } from "@/model/layers";
import type { RenderSettings } from "@/settings";
import { startPreviewAssets } from "@/three/previewAssets";
import { useAdaptivePreviewPreparation } from "@/useAdaptivePreviewPreparation";
import type { LabelProblems } from "@/useLabelProblems";
import { useOpeningFrame } from "@/useOpeningFrame";
import type { PreviewView } from "@/usePreviewView";
import type { ProofPreview } from "@/useSoftProof";
import { useStableCallback } from "@/useStableCallback";

// Resolve the chunk directly: a Suspense retry can leave the pane empty
// for several frames after the module has arrived.
type CanViewComponent = typeof import("@/components/CanView").CanView;
type CanViewProps = ComponentPropsWithRef<CanViewComponent>;
const loadCanView = () => import("@/components/CanView");

function useCanView(active: boolean, mode: CanViewProps["mode"], ready: boolean, onError: (message: string) => void) {
  const visible = mode !== null;
  const [View, setView] = useState<CanViewComponent | null>(null);
  const [intent, setIntent] = useState<CanViewProps["mode"]>(null);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const cancel = useStableCallback(() => {
    generation.current++;
    window.clearTimeout(timer.current);
    setIntent(null);
  });
  useEffect(() => {
    if (!active || visible || !ready) cancel();
    return cancel;
  }, [active, visible, ready, cancel]);

  // Start local reads immediately. Only sustained intent (or learned idle
  // preparation) merits GPU work. Bound speculation even with held focus.
  const prepare = useStableCallback((mode: NonNullable<CanViewProps["mode"]>) => {
    if (!active || visible || !ready || document.visibilityState !== "visible" || !document.hasFocus()) return;
    cancel();
    const ticket = generation.current;
    startPreviewAssets(mode);
    void loadCanView().then(m => {
      if (ticket === generation.current) return m.preloadCanAssets(mode);
    }).catch(error => console.warn("Could not preload 3D preview:", error));
    timer.current = window.setTimeout(() => {
      if (ticket !== generation.current) return;
      setIntent(mode);
      timer.current = window.setTimeout(cancel, 3000);
    }, 120);
  });
  useEffect(() => {
    if ((!visible && !intent) || View) return;
    if (mode) startPreviewAssets(mode);
    let cancelled = false;
    void loadCanView().then(
      m => { if (!cancelled) setView(() => m.CanView); },
      (error: unknown) => {
        if (!cancelled && visible) onError(translate("The 3D view failed to load: {{error}}", { error: errMsg(error) }));
      },
    );
    return () => { cancelled = true; };
  }, [visible, mode, intent, View, onError]);
  return { CanView: View, intent, prepare, cancel };
}

export function useCanScene({ active, ready, doc, preview, setRenderError, canvasSource, drawLayers, render }: {
  active: boolean;
  /** Nothing else is going on, so a view may load early. */
  ready: boolean;
  doc: Doc;
  preview: Pick<PreviewView, "viewMode" | "canSceneMode">;
  setRenderError: LabelProblems["setRenderError"];
  canvasSource: ProofPreview["canvasSource"];
  drawLayers: Layer[];
  render: RenderSettings;
}) {
  const { viewMode, canSceneMode } = preview;
  const { CanView, intent, prepare, cancel: cancelPreparation } =
    useCanView(active, active && viewMode !== "2d" ? canSceneMode : null, ready, setRenderError);
  const opening = useOpeningFrame(active && viewMode !== "2d", active ? canvasSource : null, drawLayers, render.bleedIn);
  const preparationRevision = useMemo(() => ({ doc, source: canvasSource, render }),
    [doc, canvasSource, render]);
  const stopIdlePreparation = useAdaptivePreviewPreparation({
    active, ready,
    mode: viewMode === "2d" ? null : canSceneMode,
    revision: preparationRevision, prepare, cancel: cancelPreparation,
  });
  const prepareView = (mode: NonNullable<CanViewProps["mode"]>) => {
    stopIdlePreparation();
    prepare(mode);
  };
  return { CanView, intent, opening, prepareView, cancelPreparation };
}
