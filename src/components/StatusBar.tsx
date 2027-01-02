// StatusBar.tsx — the toolbar under the preview: the zoom readout, the
// Label | Mask | Rendered | Can control with its Compare note, Proof colors,
// and the Can and Rendered views' own knobs (one can or four, Lighting,
// Curve). It keeps no state of its own: App passes everything in. viewState,
// the one answer to which view the preview is in, lives here too.
import { useId, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Can, FourPack } from "@/components/icons";
import type { Command } from "@/components/CommandMenu";
import { useCachedT } from "@/i18n";
import { cn } from "@/lib/utils";
import type { RenderSettings } from "@/settings";
import type { CanSceneMode } from "@/three/canScene";
import type { ProofPreview } from "@/useSoftProof";

/** "rendered" is the flat label in the 3D scene (CanSceneMode "flat"). */
export type ViewMode = "2d" | "can" | "rendered";
/** Which view the preview is in. The 2D divider anywhere between its ends is
 *  "compare": neither Label nor Mask. The status bar and the View menu checks
 *  both read this, so they can't disagree. */
export const viewState = (mode: ViewMode, split: number) =>
  mode !== "2d" ? mode : split === 0 ? "label" : split === 100 ? "mask" : "compare";

/** The status bar's clickable zoom readout: a faint idle border so it reads
 *  as a control, not as text like the readouts beside it. It goes on a
 *  wrapping label so the "%" sits inside the border. */
const STATUS_CONTROL = "min-h-6 touch:min-h-tap rounded-md border border-border bg-field text-xs text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";

/** One segment of a status-bar segmented control (the view and the 1|4 can count). */
const segmentClass = (on: boolean) =>
  cn("min-h-6 px-2 py-0.5 text-xs touch:min-h-tap touch:min-w-tap outline-none focus-visible:inset-ring-2",
    on ? "bg-primary text-primary-foreground focus-visible:inset-ring-primary-foreground"
      : "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:inset-ring-ring");
/** The four preview views in keys-1–4 order, as the status bar lists them. */
const VIEWS = [
  { state: "label", label: "Label", id: "view-label" },
  { state: "mask", label: "Mask", id: "view-mask" },
  { state: "rendered", label: "Rendered", id: "view-rendered" },
  { state: "can", label: "Can", id: "view-can" },
] as const;

/** Preview toolbar, in every view. It makes the same room for the inspector
 *  sheet as the preview pane above it. On a phone it wraps onto a second row
 *  instead of scrolling sideways, its fixed height becoming a minimum to fit
 *  it, mouse or finger; on a touch screen it also grows to fit its 44px
 *  controls. */
export function StatusBar({
  phone, besideInspector, zoomField, zoomDraft, setZoomDraft, applyTypedZoom, shownZoomPct,
  view, byId, singleKeyShortcuts, canSceneMode, prepareView, cancelPreparation, proofProfile, proof,
  cans, setCans, lightDeg, setLightDeg, curvePct, setCurvePct,
}: {
  phone: boolean;
  /** A landscape phone's inspector is open on the right, over this bar's end. */
  besideInspector: boolean;
  /** useZoomPan writes a gesture's live zoom straight to this field. */
  zoomField: RefObject<HTMLInputElement | null>;
  /** The zoom being typed; null shows shownZoomPct. */
  zoomDraft: string | null;
  setZoomDraft: (draft: string | null) => void;
  applyTypedZoom: () => void;
  shownZoomPct: number;
  /** Outside 2D this is the view mode itself, so it also says which knobs show. */
  view: ReturnType<typeof viewState>;
  /** App's command table by id: a view button's label, shortcut and action. */
  byId: (id: string) => Command;
  singleKeyShortcuts: boolean;
  /** The scene the Can view opens with from 2D: one can or the four-pack. */
  canSceneMode: CanSceneMode;
  /** The Rendered and Can views start loading on hover or focus, and cancel on leaving. */
  prepareView: (mode: CanSceneMode) => void;
  cancelPreparation: () => void;
  /** Set only while PDFs are CMYK with a printer profile to proof against. */
  proofProfile: RenderSettings["printerProfile"];
  proof: ProofPreview;
  cans: 1 | 4;
  setCans: (cans: 1 | 4) => void;
  lightDeg: number;
  setLightDeg: (deg: number) => void;
  curvePct: number;
  setCurvePct: (pct: number) => void;
}) {
  // Cached like App's own: the bar re-renders with every App render.
  const t = useCachedT();
  // The status bar's "Compare" note, which the view group points at so a
  // screen reader hears the state too. useId: each open tab has its own.
  const compareId = useId();
  const twoD = view !== "rendered" && view !== "can";
  return (
    <div className={cn("flex h-8 shrink-0 items-center overflow-x-auto border-t border-border bg-sidebar px-2 touch:h-auto",
      phone && "h-auto min-h-8 flex-wrap", "transition-[margin] duration-200",
      besideInspector && "mr-[300px]")}>
      {/* The "%" sits inside the border so the readout is one control;
          clicking it focuses the input. */}
      <label className={`flex shrink-0 items-center px-1 py-0.5 focus-within:text-foreground focus-within:ring-2 focus-within:ring-ring ${STATUS_CONTROL}`}>
        <input
          ref={zoomField}
          value={zoomDraft ?? String(shownZoomPct)}
          onChange={(e) => setZoomDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => applyTypedZoom()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "Escape") {
              e.preventDefault();
              // Blur commits the draft, so clear it before that handler runs.
              flushSync(() => setZoomDraft(null));
              e.currentTarget.blur();
            }
          }}
          title={t("Type a zoom percentage. 100 fits the view.")}
          aria-label={t("Zoom percentage")}
          className="w-8 bg-transparent text-right tabular-nums outline-none touch:w-10 touch:text-tap" />
        %
      </label>
      <span className="mx-2 h-3.5 w-px shrink-0 bg-border" />
      {/* Pick a view directly; keys 1–4 do the same. Mid-split (Compare)
          none is pressed and the group is described by the Compare
          note. Each label starts with its visible text. */}
      <div role="group" aria-label={t("View mode")} aria-keyshortcuts={singleKeyShortcuts ? "1 2 3 4" : undefined}
        aria-describedby={view === "compare" ? compareId : undefined}
        className="flex shrink-0 overflow-hidden rounded-md border border-border bg-field">
        {VIEWS.map((v) => {
          const warm = twoD && (v.state === "rendered" || v.state === "can")
            ? () => prepareView(v.state === "rendered" ? "flat" : canSceneMode) : undefined;
          const command = byId(v.id);
          return (
            <button key={v.id} type="button" aria-pressed={view === v.state}
              title={command.key ? t("{{name}} view ({{shortcut}})", { name: command.label, shortcut: command.key }) : undefined}
              onPointerEnter={warm} onFocus={warm}
              onPointerLeave={warm && cancelPreparation} onBlur={warm && cancelPreparation}
              onClick={() => command.run()}
              className={segmentClass(view === v.state)}>
              {command.label}
            </button>
          );
        })}
      </div>
      {view === "compare" && <span id={compareId} className="ml-2 shrink-0 text-xs text-muted-foreground">{t("Compare")}</span>}
      {proofProfile && view !== "mask" && <>
        <button type="button" aria-pressed={proof.enabled} aria-busy={proof.pending}
          title={t("Preview print colors with {{profile}}", { profile: proofProfile.name })}
          onClick={proof.toggle}
          className={`ml-2 flex shrink-0 items-center gap-1.5 rounded border border-border ${segmentClass(proof.enabled)}`}>
          {proof.pending && <span aria-hidden="true" className="size-3 animate-spin rounded-full border border-current border-r-transparent" />}
          {t("Proof colors")}
        </button>
      </>}
      {view === "can" && (
        <div role="group" aria-label={t("Cans shown")}
          className="ml-2 flex shrink-0 overflow-hidden rounded border border-border">
          {([1, 4] as const).map((n) => (
            <button key={n} type="button" aria-pressed={cans === n}
              title={n === 1 ? t("One can") : t("Four-pack")}
              aria-label={n === 1 ? t("One can") : t("Four-pack")}
              onClick={() => setCans(n)}
              className={segmentClass(cans === n)}>
              {n === 1 ? <Can className="size-4" /> : <FourPack className="size-4" />}
            </button>
          ))}
        </div>
      )}
      {view === "can" && (
        <label title={t("Turn the lights around the can")}
          className="ml-2 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {t("Lighting")}
          <input type="range" aria-label={t("Lighting")} min={-180} max={180} step={5}
            value={lightDeg} onChange={(e) => setLightDeg(Number(e.target.value))}
            className="w-24 accent-primary touch:min-h-tap" />
          <span className="w-10 tabular-nums">{lightDeg}°</span>
        </label>
      )}
      {view === "rendered" && (
        <label title={t("Bend the label like it's on a can: 0% flat, 100% the can's curve")}
          className="ml-2 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {t("Curve")}
          <input type="range" aria-label={t("Curve")} min={0} max={100} step={1}
            value={curvePct} onChange={(e) => setCurvePct(Number(e.target.value))}
            className="w-24 accent-primary touch:min-h-tap" />
          <span className="w-8 tabular-nums">{curvePct}%</span>
        </label>
      )}
    </div>
  );
}
