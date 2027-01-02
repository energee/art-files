// CanView.tsx — React wrapper around the vanilla-three CanScene: mounts the
// scene on demand and keeps it briefly across 2D visits. Background tabs
// unmount this component, so only the front tab can own a WebGL context.
import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState,
} from "react";
import { useTranslation } from "@/i18n";
import { CanScene, type CanSceneMode } from "@/three/canScene";
import { watchDisplayScale } from "@/displayScale";
import { buildLabelTextures, releaseLabelTextures, type LabelTextures } from "@/three/labelTextures";
import type { CanvasRenderSource } from "@/canvas/draw";
import type { PaintedFrame } from "@/useOpeningFrame";
import type { EditSurface } from "@/surface";
import { refinePreview } from "@/three/previewDetail";
import { planLayers } from "@/planLayers";
import type { Layer } from "@/model/layers";
import { cn, errMsg } from "@/lib/utils";

export { preloadCanAssets } from "@/three/canScene";

export interface CanViewHandle {
  /** Dolly to a multiple of the mode's framing distance — 1 is "as framed", 2
   *  twice as close. The only thing the host pushes in through the ref: the
   *  view travels back out through onZoom, and travels in at build time
   *  through initialView, for the StrictMode reason noted there. */
  setZoom: (zoom: number) => void;
}

const SCENE_IDLE_MS = 30_000;

interface BuiltTextures {
  source: CanvasRenderSource; layers: Layer[]; bleedIn: number; textures: LabelTextures;
}

export const CanView = forwardRef<CanViewHandle, {
  /** Die-cut corner radius, % of the label's short edge (Settings layer). */
  cornerRadiusPct: number;
  /** Foil-mask blur, % of label width (Settings layer). */
  edgeSoftnessPct: number;
  /** The Rendered view's bend, % of the can's own curvature (0 = flat). */
  curvePct: number;
  /** The light rig's turn about the can, in degrees (0 = the default rig). */
  lightDeg: number;
  /** The resolved layers that draw, in draw order (the same list the 2D
   *  preview plans from). */
  layers: Layer[];
  /** The render source: fonts + decoded bitmaps for drawPlate, assembled
   *  from the display list. Null means "not ready yet". */
  source: CanvasRenderSource | null;
  opening?: React.RefObject<PaintedFrame | null>;
  onFirstFrame?: () => void;
  /** Repaint trigger only — see PreviewCompare's prop of the same name. */
  bleedIn: number;
  /** Null while the foreground document is showing Label or Mask. */
  mode: CanSceneMode | null;
  surface?: EditSurface;
  /** Direct manipulation must not wait for the inspector's edit debounce. */
  interactive?: boolean;
  /** Hidden warm-up after sustained intent, never a camera owner. */
  prepare?: CanSceneMode | null;
  /** Current dolly as a multiple of the mode's framing distance (1 = as
   *  framed) plus the pan as a fraction of the frame, on every camera change,
   *  so the host can show the zoom and hand the view to the 2D pane. */
  onZoom?: (zoom: number, pan: { x: number; y: number }) => void;
  /** Where the view being left off was — applied to the scene as it is built,
   *  not through a ref afterwards: under StrictMode the scene that survives is
   *  created after the host's effects have run, so anything pushed in from
   *  outside landed on the instance that was about to be thrown away. */
  initialView?: { zoom: number; pan: { x: number; y: number } };
  /** A failed texture rebuild, with "" on the next successful one — the
   *  same render-error channel PreviewCompare reports on, so a 3D failure
   *  reaches the error strip instead of freezing the can on stale textures
   *  with only a console.warn. */
  onRenderError: (message: string) => void;
  /** An export is running: the host's "Building …" note takes the bottom-left
   *  corner this view's "rendering…" spinner uses, so the spinner stands down. */
  exporting?: boolean;
}>(function CanView({
  layers, source, opening, onFirstFrame, bleedIn, mode, surface, interactive, prepare = null, cornerRadiusPct,
  edgeSoftnessPct, curvePct, lightDeg, onZoom, initialView, onRenderError, exporting,
}, ref) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CanScene | null>(null);
  // Reuse plates during short 2D visits. Their CPU backing stores and source
  // metadata have the same lifetime as the parked scene, not the editor.
  const lastBuilt = useRef<BuiltTextures | null>(null);
  const [loading, setLoading] = useState(false);
  const started = useRef(false);
  // True only while the right button is down, which is the button
  // OrbitControls pans with — the 3D half of the 2D pane's pan cursor. A
  // left-drag orbits and a wheel dollies, and neither wants the grab hand.
  const [panning, setPanning] = useState(false);

  useImperativeHandle(ref, () => ({
    setZoom: (zoom: number) => sceneRef.current?.setZoom(zoom),
  }), []);

  const visible = mode !== null;
  const target = mode ?? prepare;
  const running = target !== null;
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;
  const release = useCallback(() => {
    sceneRef.current?.dispose();
    sceneRef.current = null;
    releaseLabelTextures(lastBuilt.current?.textures ?? null);
    lastBuilt.current = null;
  }, []);

  useEffect(() => {
    if (!running) {
      started.current = false;
      setPanning(false);
      if (!sceneRef.current) return;
      if (!sceneRef.current.pause()) {
        release();
        return;
      }
      const timer = setTimeout(release, SCENE_IDLE_MS);
      return () => clearTimeout(timer);
    }
    const container = containerRef.current!;
    try {
      sceneRef.current ??= new CanScene(container, target);
    } catch (error) {
      if (visible) onRenderError(errMsg(error));
      else console.warn("Could not prepare 3D preview:", error);
      return;
    }
    if (!visible) return;
    const scene = sceneRef.current;
    scene.onZoomChange = (z, pan) => onZoomRef.current?.(z, pan);
    // Take the pane's camera only on entry. Live 3D changes travel back out
    // via onZoom, not through this effect.
    if (initialView) { scene.setZoom(initialView.zoom); scene.setPan(initialView.pan); }
    const resize = () => scene.resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    const unsubscribe = watchDisplayScale(resize);
    return () => {
      unsubscribe();
      ro.disconnect();
      scene.onZoomChange = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, visible, release]);
  useEffect(() => release, [release]);
  useEffect(() => {
    // Editing in 2D invalidates a parked scene's texture pair. Don't keep
    // the previous document and its full-size rasters alive until re-entry.
    const built = lastBuilt.current;
    if (!running && built && (built.source !== source || built.layers !== layers || built.bleedIn !== bleedIn)) release();
  }, [running, source, layers, bleedIn, release]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!surface || !scene || !visible) return;
    surface.projection = scene.projection;
    scene.onProjection = surface.refresh;
    return () => {
      scene.onProjection = undefined;
      surface.projection = null;
    };
  }, [surface, visible]);

  // Schedule the opening build on the next task, not after an edit debounce.
  // Once a build starts, batch edits to avoid a ~3.4M px pass per key.
  // Inputs the last build already used (a re-entry with no edit since) skip
  // the rebuild and the debounce; see lastBuilt.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!running || !source || !scene) return;
    let cancelIdle: (() => void) | undefined;
    let pending: AbortController | undefined;
    const cancelDetail = () => {
      scene.onDraw = undefined;
      cancelIdle?.();
      pending?.abort();
    };
    const failed = (err: unknown) => {
      if (visible) onRenderError(errMsg(err));
      else console.warn("Could not prepare 3D textures:", err);
    };
    const show = (textures: LabelTextures) => {
      scene.applyTextures(textures);
      releaseLabelTextures(lastBuilt.current?.textures ?? null, textures);
      if (visible) onRenderError("");
      const { detail } = textures;
      const apply = (full: LabelTextures) => {
        scene.onDraw = undefined;
        scene.applyTextures(full);
        releaseLabelTextures(textures, full);
        if (lastBuilt.current?.textures === textures) lastBuilt.current.textures = full;
      };
      let first = visible;
      scene.onDraw = zoom => {
        if (first) {
          first = false;
          onFirstFrame?.();
        }
        if (!detail) {
          scene.onDraw = undefined;
          return;
        }
        // No worker, cache entry or second upload for transient pointers
        // and keystrokes. Refine only after the draft stops changing.
        if (interactive) {
          scene.onDraw = undefined;
          const timer = window.setTimeout(() => {
            try { apply(detail.finish()); } catch (err) { failed(err); }
          }, 150);
          cancelIdle = () => window.clearTimeout(timer);
          return;
        }
        // An explicit zoom should not wait on a cache read or worker startup.
        if (Math.round(zoom * 100) > 100) {
          cancelDetail();
          try { apply(detail.finish()); } catch (err) { failed(err); }
          return;
        }
        if (cancelIdle) return;
        const finish = () => {
          pending = new AbortController();
          void refinePreview(detail, source, !!textures.mask, pending.signal, apply).catch(failed);
        };
        if (window.requestIdleCallback) {
          const id = window.requestIdleCallback(finish, { timeout: 300 });
          cancelIdle = () => window.cancelIdleCallback(id);
        } else {
          const id = window.setTimeout(finish, 50);
          cancelIdle = () => window.clearTimeout(id);
        }
      };
    };
    if (lastBuilt.current?.source === source && lastBuilt.current.layers === layers && lastBuilt.current.bleedIn === bleedIn) {
      started.current = true;
      show(lastBuilt.current.textures);
      return cancelDetail;
    }
    if (!interactive) setLoading(true);
    const build = () => {
      started.current = true;
      try {
        const frame = visible ? opening?.current : null;
        const plan = frame?.plan ?? planLayers(layers, source.m, source.planAssets, { skip: source.skip });
        const textures = buildLabelTextures(plan, source.drawAssets, source.fontCss, lastBuilt.current?.textures ?? null,
          (art, foil) => {
            const width = scene.beginArtwork(art, foil);
            // Hidden preparation has no first frame to race. Paint only once.
            // While a gesture is moving, upload a matched art/mask draft;
            // the idle refinement below promotes the final frame as usual.
            return interactive ? 1200 : visible ? width : 0;
          }, frame ?? undefined);
        show(textures);
        lastBuilt.current = { source, layers, bleedIn, textures };
      } catch (err) {
        failed(err);
      } finally {
        setLoading(false);
      }
    };
    if (interactive) {
      const frame = requestAnimationFrame(build);
      return () => { cancelAnimationFrame(frame); cancelDetail(); };
    }
    const timer = setTimeout(build, started.current ? 150 : 0);
    return () => { clearTimeout(timer); cancelDetail(); setLoading(false); };
    // onRenderError is a useState setter in App — identity-stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, visible, source, layers, bleedIn, opening, onFirstFrame, interactive]);

  useEffect(() => {
    if (target) sceneRef.current?.setMode(target);
  }, [target, visible]);

  useEffect(() => {
    if (running) sceneRef.current?.setCurve(curvePct / 100);
  }, [running, visible, curvePct]);

  useEffect(() => {
    if (running) sceneRef.current?.setLight(lightDeg);
  }, [running, visible, lightDeg]);

  useEffect(() => {
    if (running) sceneRef.current?.setLabelOptions({
      cornerRadiusPct,
      edgeSoftnessRatio: edgeSoftnessPct / 100,
    });
  }, [running, visible, cornerRadiusPct, edgeSoftnessPct]);

  return (
    <div
      hidden={!running}
      inert={!visible}
      className={cn("h-full w-full", visible ? "relative" : "invisible pointer-events-none absolute inset-0",
        panning && "cursor-grabbing")}
      // OrbitControls does the panning and suppresses the context menu itself;
      // these only dress the gesture, so a two-finger drag reads the same here
      // as over the 2D preview. Pointer capture lives on the canvas
      // OrbitControls owns, so the release still bubbles through here even
      // when the drag ends outside the pane.
      onPointerDown={(e) => { if (e.button === 2) setPanning(true); }}
      onPointerUp={() => setPanning(false)}
      onPointerCancel={() => setPanning(false)}
    >
      {/* Paints the 3D stage's backdrop: the renderer clears transparent, so
          the flat colour behind the can comes from the app's own theme token
          (see canScene's note) rather than a hex duplicated in the scene. */}
      <div ref={containerRef} tabIndex={0} role="region" aria-label={t("3D can view: arrows pan; Shift plus arrows rotates")} className="absolute inset-0 overflow-hidden rounded-md bg-background" />
      {loading && !exporting && (
        <span className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-foreground" />
          {t("rendering…")}
        </span>
      )}
    </div>
  );
});
