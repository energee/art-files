// InPlacePlainField.tsx — the IN-PLACE editor for choice, number and code
// text layers, opened on the preview: one plain box over
// the layer's drawn glyphs at label metrics (turned with the text for a
// rotated layer), with the sidebar's validation error under it. Split out of
// PreviewCompare.tsx (#433), which owns when a session opens and closes.
import { useState } from "react";
import { createPortal } from "react-dom";
import { useChoiceList } from "./useChoiceList";
import { strokeSpec, type MeasureFace } from "@/plan";
import { useTranslation } from "@/i18n";
import { facesOf } from "@/planLayers";
import type { LayerBox } from "@/hittestLayers";
import type { TextLayer, TextLine } from "@/model/layers";
import { uppercaseOf } from "@/model/layers";
import { parseNumberInput, validateLayerInput } from "@/model/fields";
import { PAGE, trackedWidth } from "@/layout";
import { FACE_WEIGHT } from "@/fonts";
import { cn } from "@/lib/utils";
import { cqh, inkOf, pageBox, SEL_PAD, textStroke } from "./previewOverlay";
import { tabOutKey } from "./TextEditor";
import type { CanvasAssets } from "@/canvas/draw";
import { useSurfaceEditing } from "./SurfaceField";

/** Keep the value as typed and flag it when the sidebar's check rejects it. */
export function InPlacePlainField(props: {
  layer: TextLayer;
  fontCss: string;
  proof?: CanvasAssets["proof"];
  /** The layer's drawn box, label-space points, BLEED_SHIFT applied. */
  box: LayerBox;
  /** The canvas's own measure, so a suffix lands where the render puts it. */
  measure: MeasureFace;
  onApply: (lines: TextLine[]) => void;
  onTabOut: () => boolean;
  /** Ends the session, keeping what was typed: Enter or Escape. */
  onClose: () => void;
  /** Click-away guard (see PreviewCompare's pointerdown capture effect). */
  fieldRef: React.RefObject<HTMLDivElement | null>;
  toolbarRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const projected = useSurfaceEditing();
  const { layer, fontCss, box: b, measure, onApply, onClose, fieldRef } = props;
  const st = layer.style;
  const rotated = layer.rotation === 90;
  const faces = facesOf(layer);
  const size = layer.size;
  const typed = layer.lines[0]?.text ?? "";
  const label = t("Edit {{name}} text", { name: (layer.title ?? layer.name).toLowerCase() });
  const [original] = useState(typed);
  const choices = layer.input ? undefined : layer.choices;
  const picker = useChoiceList(`${layer.id}-content`, choices, typed, typed !== original, (text) => {
    if (text !== typed) onApply([{ ...st, text }]);
    onClose();
  }, label);
  const ls = st.letterSpacing ?? 0;
  const stroke = strokeSpec(st);
  const edge = stroke?.w ?? 0;
  const uppercase = uppercaseOf(layer);
  // A native input clips ink at its content edges. Centre the value in
  // its own advance plus room for the stroke and caret on both sides.
  // Only remeasure when the box includes a suffix or has a fixed width.
  let advance = rotated ? b.h : b.w;
  if (layer.suffix || layer.width !== undefined) {
    const text = uppercase ? typed.toUpperCase() : typed;
    advance = trackedWidth(measure(text, size, faces.base, layer.fontFamily), text, ls) + ls;
  }
  // The sidebar's check: input kept as typed, a bad value flagged.
  const check = typed === "" ? { ok: true } : validateLayerInput(layer, typed);
  const errorId = `${layer.id}-inplace-error`;
  // The chip hangs under the box, or over it when the box sits in the
  // sheet's bottom fifth; it grows leftward from a box right of centre. Either
  // way it stays inside the preview frame, which clips.
  const chipAt = cn(b.y + b.h > PAGE.h * 0.8 ? "bottom-full mb-2" : "top-full mt-2",
    b.x + b.w / 2 > PAGE.w / 2 ? "right-0" : "left-0");
  return (
    <div
      ref={fieldRef}
      data-surface-session="field"
      className="absolute"
      style={{
        ...pageBox(b.x, b.y, b.w, b.h, SEL_PAD),
        fontSize: cqh(size),
        lineHeight: 1,
        fontFamily: fontCss,
        fontWeight: FACE_WEIGHT[faces.base],
        // Unkerned like drawPlate; the input inherits it through
        // preflight's `font: inherit` (#144).
        fontKerning: "none",
        letterSpacing: cqh(ls),
        color: inkOf(st, props.proof),
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      // The input is only as wide as its value: a press elsewhere in the box
      // keeps (or brings back) focus in it rather than dropping it to <body>.
      onMouseDown={(e) => {
        const input = e.currentTarget.querySelector("input");
        if (e.target === input) return;
        e.preventDefault();
        input?.focus();
      }}
      onKeyDown={tabOutKey(props.onTabOut)}
    >
      {/* The row the field sits on. Unrotated it just fills the box;
          rotated it is the SAME row, sized to the drawn column, centred
          in the (tall, narrow) box and turned -90deg to match the
          canvas. */}
      <div
        className="absolute flex items-center"
        style={{
          ...textStroke(stroke, props.proof),
          justifyContent: layer.align === "justify" ? "left" : layer.align,
          ...(rotated ? {
            left: "50%",
            top: "50%",
            width: cqh(b.h),
            height: cqh(b.w),
            transform: "translate(-50%, -50%) rotate(-90deg)",
          } : { inset: SEL_PAD }),
        }}
      >
        <input
          autoFocus
          value={typed}
          inputMode={layer.input === "number" ? "decimal" : undefined}
          aria-label={label}
          {...(choices?.length ? picker.input : {})}
          aria-invalid={!check.ok || undefined} aria-describedby={check.ok ? undefined : errorId}
          onFocus={(e) => {
            if (layer.input === "number") return e.currentTarget.select();
            const end = e.currentTarget.value.length;
            e.currentTarget.setSelectionRange(end, end);
          }}
          onChange={(e) => {
            picker.reset();
            onApply([{ ...st, text: e.target.value }]);
          }}
          onKeyDown={(e) => {
            // WebKit's IME-confirming Enter arrives after compositionend as keyCode 229.
            if (e.nativeEvent.isComposing || e.keyCode === 229 || picker.onKeyDown(e)) return;
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault(); e.stopPropagation(); onClose();
            }
            if (layer.input !== "number" || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            // Keep the native number field's unit step without normalizing
            // partial decimals (or hiding invalid text) while typing, and keep
            // the typed separator and precision: 5,00 steps to 6,00.
            const n = typed.trim() ? parseNumberInput(typed) : 0;
            if (!Number.isFinite(n)) return;
            const separator = typed.includes(",") ? "," : ".";
            const digits = typed.trim().split(separator)[1]?.length ?? 0;
            const stepped = n + (e.key === "ArrowUp" ? 1 : -1);
            const clamped = Math.max(layer.min ?? -Infinity, Math.min(layer.max ?? Infinity, stepped));
            // Retain typed zeros, but never round a fractional bound past itself.
            const boundDigits = clamped === stepped ? 0 : (String(clamped).split(".")[1]?.length ?? 0);
            const precision = Math.min(100, Math.max(digits, boundDigits));
            const next = clamped.toFixed(precision).replace(".", separator);
            if (next !== typed) onApply([{ ...st, text: next }]);
          }}
          className="min-w-0 shrink-0 bg-transparent text-center outline-none caret-sky-400"
          style={{
            width: `calc(${cqh(advance + 2 * edge)} + 2px)`,
            height: `calc(100% + ${cqh(2 * edge)})`,
            // The extra ink must not move the value or its suffix.
            marginInline: `calc(-${cqh(edge)} - 1px)`,
            textTransform: uppercase ? "uppercase" : undefined,
          }}
        />
        {layer.suffix && (
          // The drawn tail is hidden with its layer for the session, so
          // the editor redraws it, uneditable, right after the value.
          <span className="whitespace-nowrap">{layer.suffix}</span>
        )}
      </div>
      {(picker.list || projected) && createPortal(
        <div ref={props.toolbarRef} data-surface-session="toolbar" className="fixed z-50 w-60"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}>
          {picker.list}
          {projected && !check.ok && (
            <p id={errorId} role="alert" className="rounded-sm bg-popover px-1 font-sans text-xs text-destructive-text shadow-sm">{check.error}</p>
          )}
        </div>,
        document.body,
      )}
      {!projected && !check.ok && (
        // Outside the rotated row so it reads level; UI face, clear of the ticks.
        <p id={errorId} className={cn("absolute whitespace-nowrap rounded-sm bg-popover px-1 font-sans text-xs font-normal leading-4 tracking-normal normal-case text-destructive-text shadow-sm", chipAt)}>{check.error}</p>
      )}
    </div>
  );
}
