// InPlaceRichField.tsx — the IN-PLACE editing session for a rich text
// layer, opened on the preview (a click on the selected layer, a double-click
// or double-tap, Enter, the inspector's T button or Tab): TextEditor's rich-lines
// field positioned over the layer's drawn glyphs at label metrics, with its
// Header/Bold/White-ink pill portaled to <body>. Split out of
// PreviewCompare.tsx (#433), which owns when a session opens and closes.
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Check, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LiveView } from "@/useZoomPan";
import { useTranslation } from "@/i18n";
import { facesOf } from "@/planLayers";
import type { LayerBox } from "@/hittestLayers";
import { strokeSpec, type Face } from "@/plan";
import type { TextLayer, TextLine } from "@/model/layers";
import { uppercaseOf } from "@/model/layers";
import { FONT_ASC, FONT_DESC, PAGE } from "@/layout";
import type { Style } from "@/types";
import { FACE_WEIGHT } from "@/fonts";
import { tabOutKey, TextToolbarButtons, useTextField, type LinePaint } from "./TextEditor";
import { corner, cqh, inkOf, textStroke } from "./previewOverlay";
import { paneBounds, toolbarPosition } from "./inspectorPlacement";
import { QuickTypeFields } from "./InspectorQuickTools";
import type { Patch } from "./LayerInspectorControls";
import type { CanvasAssets } from "@/canvas/draw";

/** An in-place field's painter for a text layer: plain runs in the layer's
 *  base face, bold runs / header lines in its bold face (facesOf — the same
 *  pair planLayers draws with), white-ink runs as inkOf paints a white-ink
 *  layer, everything else in the layer's ink. FACE_WEIGHT is
 *  the one face→CSS-weight table measure and draw already share. Lines and
 *  runs inherit wrapping from the field. */
function paintFor(faces: { base: Face; bold: Face }, st: Style, proof?: CanvasAssets["proof"]): LinePaint {
  const plainWeight = String(FACE_WEIGHT[faces.base]);
  const boldWeight = String(FACE_WEIGHT[faces.bold]);
  const ink = inkOf(st, proof);
  const white = inkOf({ ...st, layer: "white" }, proof);
  return (el, l) => {
    el.className = "outline-none";
    el.style.fontWeight = l.bold || l.header ? boldWeight : plainWeight;
    el.style.color = l.white ? white : ink;
  };
}

/** Where the session opened. Inspector edits have no pointer position. */
export interface RichStart {
  point?: { x: number; y: number };
  sheet: HTMLDivElement;
}

/** The IN-PLACE session for a rich text layer: the same rich-lines engine as
 *  the sidebar field (useTextField), but the contenteditable sits over the
 *  layer's own spot on the sheet at label metrics, so `**bold**` and
 *  `_white ink_` show as bold and white ink rather than as punctuation. The
 *  canvas skips the layer for the session (see PreviewCompare's onEditSession), so this DOM
 *  text IS the layer while you type, and the Header/Bold/White-ink toggles
 *  float above it as a fixed pill, portaled to <body> so App's CSS zoom
 *  scales the text with the artwork but never the toolbar chrome. */
export function InPlaceRichField(props: {
  layer: TextLayer;
  fontCss: string;
  proof?: CanvasAssets["proof"];
  fontFamily?: string;
  onEditType?: (patch: Patch) => void;
  /** The layer's drawn box, label-space points, BLEED_SHIFT applied. */
  box: LayerBox;
  start: RichStart;
  onTabOut: () => boolean;
  onApply: (lines: TextLine[]) => void;
  onUppercase: (uppercase: boolean) => void;
  /** Ends the session, keeping what was typed: Escape (Enter is a new line). */
  onClose: () => void;
  /** Click-away guards — the field wrapper and the portaled pill both count
   *  as "inside the session" (see PreviewCompare's pointerdown capture effect). */
  fieldRef: React.RefObject<HTMLDivElement | null>;
  toolbarRef: React.RefObject<HTMLDivElement | null>;
  liveView?: LiveView;
  onOpenProperties?: () => void;
}) {
  const { t } = useTranslation();
  const { layer, fontCss, box, start, onApply, onClose, fieldRef, toolbarRef } = props;
  const { point } = start;
  const size = layer.size;
  const leading = (layer.leading ?? 1.2) * size;
  const faces = facesOf(layer);
  const rotated = layer.rotation === 90;
  // Rebuilt only when the layer's faces, ink or proof change — the field seeds
  // from it, and every reseed repaints every line and run through it.
  const paint = useMemo(
    () => paintFor(faces, layer.style, props.proof),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [faces.base, faces.bold, layer.style.fill, layer.style.layer, props.proof],
  );
  const { rootRef, caret, toggle, toggleHeader, fieldProps, rememberSelection, restoreSelection } = useTextField({
    lines: layer.lines, onChange: onApply, base: layer.style,
    uppercase: uppercaseOf(layer), paint, retainSelection: true,
  });
  const restoreAfterPicker = () => {
    requestAnimationFrame(() => {
      // Clicking straight from the font popup to size gives that field focus.
      if (rootRef.current?.isConnected && !toolbarRef.current?.contains(document.activeElement)) restoreSelection();
    });
  };

  // The pill moves off text that grows under it, and otherwise holds still:
  // while typing, and while one of its own controls (Size, Font) is in use.
  const liveBox = useRef(box);
  const reposition = useRef(() => {});
  useLayoutEffect(() => {
    const pill = toolbarRef.current!;
    const pane = start.sheet.closest<HTMLElement>('[data-slot="preview-pane"]');
    const position = () => {
      const bounds = paneBounds(pane);
      pill.style.maxWidth = `${bounds.right - bounds.left}px`;
      const { width, height } = pill.getBoundingClientRect();
      const { left, top } = toolbarPosition(start.sheet.getBoundingClientRect(), liveBox.current, bounds, width, height);
      pill.style.left = `${left}px`;
      pill.style.top = `${top}px`;
    };
    reposition.current = position;
    position();
    const observer = new ResizeObserver(position);
    observer.observe(pane ?? start.sheet.parentElement!);
    observer.observe(start.sheet);
    observer.observe(pill);
    const unsubscribe = props.liveView?.subscribe(position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      unsubscribe?.();
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [start, toolbarRef, props.liveView]);
  useLayoutEffect(() => {
    liveBox.current = box;
    const pill = toolbarRef.current;
    if (!pill || pill.contains(document.activeElement)) return;
    const sheet = start.sheet.getBoundingClientRect();
    const scale = sheet.width / PAGE.w;
    const textLeft = sheet.left + box.x * scale;
    const textTop = sheet.top + box.y * scale;
    const p = pill.getBoundingClientRect();
    const overlaps = p.left < textLeft + box.w * scale && p.right > textLeft
      && p.top < textTop + box.h * scale && p.bottom > textTop;
    if (overlaps) reposition.current();
  }, [box, toolbarRef, start]);

  // The hook has seeded the DOM. Let the browser resolve wrapped rows,
  // inline runs, zoom and rotation rather than measuring the text again.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return;
    const pos = point && document.caretPositionFromPoint?.(point.x, point.y);
    if (pos && root.contains(pos.offsetNode)) {
      sel.collapse(pos.offsetNode, pos.offset);
      return;
    }
    // Older WebKit exposes the same hit as a Range.
    const range = point && document.caretRangeFromPoint?.(point.x, point.y);
    if (range && root.contains(range.startContainer)) {
      sel.collapse(range.startContainer, range.startOffset);
      return;
    }
    // Keep the caret inside a line so formatting works before the first key.
    sel.selectAllChildren(root.lastElementChild!);
    sel.collapseToEnd();
  }, [rootRef, point]);

  // CSS positions the first BASELINE where the canvas drew it: the box's
  // leading edge is FONT_ASC beyond the baseline (see planLayers), while a
  // CSS line box of `leading` height centers the font's (FONT_ASC+FONT_DESC)
  // content area inside it — the half-leading difference is the offset
  // between the two. Rotated, that edge is the box's LEFT (the column grows
  // rightward from the baseline) rather than its top.
  const cross = ((FONT_ASC + FONT_DESC) * size - leading) / 2;
  // The room to type INTO, where the text grows: from the anchor point
  // outward per the layer's alignment — to the sheet's right edge for a
  // left-aligned block, symmetric about the anchor for a centred one, back
  // to the sheet's left edge for a right-aligned one. A declared wrap width
  // is the field's width instead. The rotated column reads bottom-to-top
  // from its own start, up to the sheet's top edge.
  const { align, width } = layer;
  const ax = box.x + (align === "center" ? box.w / 2 : box.w);
  const tracking = layer.style.letterSpacing ?? 0;
  // Measure wrap width in the same units as the type, including the
  // trailing gap CSS adds after the last glyph but the planner excludes.
  const wrapWidth = width === undefined ? undefined : cqh(width + tracking);
  let place: React.CSSProperties;
  if (rotated) {
    const bottom = box.y + box.h;
    place = {
      ...corner(box.x + cross, bottom),
      width: wrapWidth ?? cqh(bottom),
      transformOrigin: "0 0",
      transform: "rotate(-90deg)",
    };
  } else if (wrapWidth) {
    place = { ...corner(box.x, box.y + cross), width: wrapWidth };
  } else if (align === "center") {
    const half = Math.min(ax, PAGE.w - ax);
    place = { ...corner(ax - half, box.y + cross), width: `${((2 * half) / PAGE.w) * 100}%` };
  } else if (align === "right") {
    place = { ...corner(0, box.y + cross), width: `${(ax / PAGE.w) * 100}%` };
  } else {
    place = { ...corner(box.x, box.y + cross), width: `${((PAGE.w - box.x) / PAGE.w) * 100}%` };
  }
  return (
    <>
      <div
        ref={fieldRef}
        className="absolute"
        style={{
          ...place,
          fontSize: cqh(size),
          lineHeight: leading / size,
          fontFamily: fontCss,
          // Unkerned, like the canvas under it and the PDF (#86, #144).
          fontKerning: "none",
          letterSpacing: cqh(tracking),
          ...textStroke(strokeSpec(layer.style), props.proof),
          textAlign: align,
          // Soft wraps never split a stored paragraph into new TextLines.
          whiteSpace: wrapWidth ? "pre-wrap" : "pre",
        }}
        // The wrapper's click/dblclick handlers hit-test the canvas;
        // interacting with the editor must not re-select or reopen.
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault(); e.stopPropagation(); onClose();
          }
        }}
      >
        <div
          {...fieldProps}
          onKeyDown={tabOutKey(props.onTabOut)}
          aria-label={t("Edit {{name}} text", { name: (layer.title ?? layer.name).toLowerCase() })}
          className="outline-none caret-sky-400"
        />
      </div>
      {createPortal(
        <div
          ref={toolbarRef}
          // Portal events still bubble through the sheet's React handlers.
          onPointerDown={(e) => { rememberSelection(); e.stopPropagation(); }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            // A portaled picker owns its first Escape; the next Escape ends
            // the text session. Its dismissal also restores the text caret.
            if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented
              || toolbarRef.current?.querySelector('[aria-expanded="true"]')
              || (e.target instanceof Element && e.target.closest('[data-slot="inline-font-list"]'))) return;
            e.preventDefault(); e.stopPropagation(); onClose();
          }}
          className="fixed z-50 flex flex-wrap items-center gap-1 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          <TextToolbarButtons caret={caret} toggle={toggle} toggleHeader={toggleHeader}
            uppercase={uppercaseOf(layer)} onUppercase={props.onUppercase} />
          {props.onEditType && (
            // Only a commit (Enter, or a picker closing) returns to the text;
            // Tab moves on through the pill like any toolbar.
            <div className="flex min-w-0 items-center border-l pl-1.5 touch:hidden"
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
                  // Let the number field commit before returning to the text.
                  requestAnimationFrame(() => { if (rootRef.current?.isConnected) restoreSelection(); });
                }
              }}>
              <QuickTypeFields layer={layer} set={props.onEditType} fontFamily={props.fontFamily}
                inlineEditor onPickerClose={restoreAfterPicker} />
            </div>
          )}
          <div className="flex items-center gap-1 border-l pl-1.5">
            {props.onOpenProperties && (
              <Button variant="ghost" size="icon-lg" title={t("Layer properties")} aria-label={t("Layer properties")}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => { onClose(); props.onOpenProperties?.(); }}>
                <SlidersHorizontal />
              </Button>
            )}
            <Button variant="ghost" size="icon-lg" title={t("Finish editing")} aria-label={t("Finish editing")}
              onPointerDown={(e) => e.preventDefault()} onClick={onClose}>
              <Check />
            </Button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
