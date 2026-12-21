import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { PAGE } from "@/layout";
import type { LayerBox } from "@/hittestLayers";
import type { EditSurface, Point, Projection } from "@/surface";

const SurfaceEditing = createContext(false);
export const useSurfaceEditing = () => useContext(SurfaceEditing);

type Boundary = { node: Node; offset: number; rect: DOMRect };
type Geometry = { selection: string; caret: string; hit: string };

/** Sample in page space, not screen space: neither the text nor its selection
 * bridges a hidden part of the cylinder or jumps to another pack copy. */
function projectedRect(rect: DOMRect, origin: DOMRect, projection: Projection, copy: number) {
  const scaleX = origin.width / PAGE.w, scaleY = origin.height / PAGE.h;
  const left = (rect.left - origin.left) / scaleX;
  const top = (rect.top - origin.top) / scaleY;
  const right = Math.min(PAGE.w, left + Math.max(rect.width / scaleX, 0.8));
  const bottom = Math.min(PAGE.h, top + Math.max(rect.height / scaleY, 0.8));
  const project = (x: number, y: number) => projection.project(x, y, copy);
  const point = (p: Point) => `${((p.x - origin.left) / scaleX).toFixed(2)},${((p.y - origin.top) / scaleY).toFixed(2)}`;
  // Both surfaces are straight vertically. Join visible runs into strips,
  // reusing each edge rather than projecting four corners per tile.
  let path = "";
  for (let x = Math.max(0, left); x < right; x += 3) {
    const next = Math.min(x + 3, right);
    let y = Math.max(0, top);
    let a = project(x, y), b = project(next, y);
    let start = "";
    while (y < bottom) {
      const end = Math.min(y + 3, bottom);
      const c = project(x, end), d = project(next, end);
      if (a && b && c && d && project((x + next) / 2, (y + end) / 2)) {
        start ||= `M${point(a)}L${point(b)}`;
      } else if (start) {
        path += `${start}L${point(b!)}L${point(a!)}Z`;
        start = "";
      }
      a = c; b = d; y = end;
    }
    if (start) path += `${start}L${point(b!)}L${point(a!)}Z`;
  }
  return path;
}

function textBoundaries(root: HTMLElement): Boundary[] {
  const result: Boundary[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let offset = 0; offset <= (node.textContent?.length ?? 0); offset++) {
      // Never put a caret between a surrogate pair.
      if (offset && offset < node.textContent!.length && /[\uDC00-\uDFFF]/.test(node.textContent![offset])) continue;
      range.setStart(node, offset);
      range.collapse(true);
      const rect = range.getClientRects()[0];
      if (rect) result.push({ node, offset, rect });
    }
  }
  return result;
}

/** Native inputs do not expose Range geometry. A noninteractive mirror shares
 * the input's actual row (including rotation), fonts, tracking and alignment. */
function inputMirror(input: HTMLInputElement) {
  const mirror = document.createElement("div");
  const css = getComputedStyle(input);
  Object.assign(mirror.style, {
    position: "absolute", left: `${input.offsetLeft}px`, top: `${input.offsetTop}px`,
    width: `${input.offsetWidth}px`, height: `${input.offsetHeight}px`,
    font: css.font, fontKerning: css.fontKerning, letterSpacing: css.letterSpacing,
    textTransform: css.textTransform, textAlign: css.textAlign,
    padding: css.padding, border: css.border, boxSizing: css.boxSizing,
    whiteSpace: "pre", pointerEvents: "none", display: "flex", alignItems: "center",
  });
  mirror.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  Object.assign(text.style, { display: "block", width: "100%", flexShrink: "0", transform: `translateX(${-input.scrollLeft}px)` });
  text.textContent = input.value || "\u200b";
  mirror.append(text);
  input.parentElement!.append(mirror);
  return mirror;
}

/** The scene remains the only source of ink. A full-size, transparent native
 * page retains browser editing, IME and rich formatting; only its selection
 * geometry is drawn over the live, lit surface. */
export function SurfaceField({ surface, box, fieldRef, point, rotated, children }: {
  surface: EditSurface;
  box: LayerBox;
  fieldRef: RefObject<HTMLDivElement | null>;
  point?: Point;
  rotated: boolean;
  children: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const copy = useRef(surface.copy).current;
  const [geometry, setGeometry] = useState<Geometry>({ selection: "", caret: "", hit: "" });
  const session = useRef<{
    locate: (point: Point, extend: boolean, start?: boolean) => void;
    selectWord: () => void;
    anchor: Boundary | number | null;
  } | null>(null);
  const initialPoint = useRef(point);

  // Runs after the child's seed and focus effects. Resolve the opening press
  // now: a delayed frame could otherwise move the caret after the first key.
  useEffect(() => {
    const frame = frameRef.current;
    const field = fieldRef.current;
    if (!frame || !field) return;
    let pending = 0;
    let mirror: HTMLElement | null = null;
    let root: HTMLElement | null = null;
    let input: HTMLInputElement | null = null;
    let editable: HTMLElement | null = null;
    let origin: DOMRect;
    const refresh = () => {
      pending = 0;
      const projection = surface.projection;
      if (!projection) { setGeometry({ selection: "", caret: "", hit: "" }); return; }
      origin = frame.getBoundingClientRect();
      observer.disconnect();
      mirror?.remove();
      input = field.querySelector("input");
      editable = field.querySelector<HTMLElement>('[contenteditable="true"]');
      root = input ? (mirror = inputMirror(input)) : editable;
      if (!root) {
        observer.observe(field, { subtree: true, childList: true, characterData: true, attributes: true });
        return;
      }
      const toPath = (rects: Iterable<DOMRect>) => Array.from(rects, (rect) => projectedRect(rect, origin, projection, copy)).join("");
      const scaleX = origin.width / PAGE.w, scaleY = origin.height / PAGE.h;
      const boxRect = new DOMRect(origin.left + box.x * scaleX, origin.top + box.y * scaleY,
        Math.max(box.w, 6) * scaleX, Math.max(box.h, 6) * scaleY);
      let selection = "", caret = "";
      if (input) {
        const start = input.selectionStart ?? 0, end = input.selectionEnd ?? start;
        const node = root.firstChild?.firstChild;
        if (node) {
          const range = document.createRange();
          range.setStart(node, Math.min(start, node.textContent!.length));
          range.setEnd(node, Math.min(end, node.textContent!.length));
          if (start === end) caret = toPath(range.getClientRects());
          else selection = toPath(range.getClientRects());
        }
      } else {
        const selected = window.getSelection();
        if (selected?.rangeCount && root.contains(selected.anchorNode) && root.contains(selected.focusNode)) {
          const range = selected.getRangeAt(0);
          if (!range.collapsed) selection = toPath(range.getClientRects());
          else {
            // collapseToEnd can leave the caret after a span, rather than
            // in its last text node. Measure the actual text end in that case.
            const line = range.startContainer;
            const rects = range.getClientRects();
            if (rects.length) caret = toPath(rects);
            else if (line instanceof HTMLElement) {
              let child = line.childNodes[range.startOffset - 1];
              while (child?.lastChild) child = child.lastChild;
              if (child instanceof Text) {
                const end = document.createRange();
                end.setStart(child, child.length);
                end.collapse(true);
                caret = toPath(end.getClientRects());
              } else {
                const r = line.getBoundingClientRect();
                const align = getComputedStyle(line).textAlign;
                const offset = align === "center" ? 0.5 : align === "right" ? 1 : 0;
                caret = toPath([rotated
                  ? new DOMRect(r.left, r.bottom - offset * r.height, r.width, 0)
                  : new DOMRect(r.left + offset * r.width, r.top, 0, r.height)]);
              }
            }
          }
        }
      }
      setGeometry({ selection, caret, hit: toPath([boxRect]) });
      observer.observe(field, { subtree: true, childList: true, characterData: true, attributes: true });
      if (initialPoint.current) {
        session.current?.locate(initialPoint.current, false);
        initialPoint.current = undefined;
      }
    };
    const schedule = () => { if (!pending) pending = requestAnimationFrame(refresh); };
    session.current = {
      anchor: null,
      selectWord: () => {
        const selected = window.getSelection();
        const node = input ? null : selected?.focusNode;
        const text = input?.value ?? node?.textContent ?? "";
        const offset = input?.selectionEnd ?? selected?.focusOffset ?? 0;
        let start = offset, end = offset;
        const word = /[\p{L}\p{N}_]/u;
        while (start > 0 && word.test(text[start - 1])) start--;
        while (end < text.length && word.test(text[end])) end++;
        if (input) input.setSelectionRange(start, end);
        else if (node && editable?.contains(node)) selected?.setBaseAndExtent(node, start, node, end);
        schedule();
      },
      locate: (client, extend, start = false) => {
        const hit = surface.projection?.pick(client.x, client.y, copy);
        if (!hit || hit.copy !== copy) return;
        (input ?? editable)?.focus({ preventScroll: true });
        const boundaries = root ? textBoundaries(root) : [];
        if (!boundaries.length) {
          if (editable) window.getSelection()?.collapse(editable.firstElementChild ?? editable, 0);
          schedule();
          return;
        }
        if (start && extend) {
          const selected = window.getSelection();
          if (input) session.current!.anchor = input.selectionDirection === "backward" ? input.selectionEnd : input.selectionStart;
          else if (selected?.anchorNode && editable?.contains(selected.anchorNode)) {
            session.current!.anchor = { node: selected.anchorNode, offset: selected.anchorOffset, rect: boundaries[0].rect };
          }
        }
        const x = origin.left + hit.x * origin.width / PAGE.w;
        const y = origin.top + hit.y * origin.height / PAGE.h;
        let nearest = boundaries[0], distance = Infinity;
        for (const candidate of boundaries) {
          const r = candidate.rect;
          const dx = Math.max(r.left - x, 0, x - r.right);
          const dy = Math.max(r.top - y, 0, y - r.bottom);
          const d = dx * dx + dy * dy;
          if (d < distance) { nearest = candidate; distance = d; }
        }
        if (input) {
          const anchor = extend && typeof session.current?.anchor === "number" ? session.current.anchor : nearest.offset;
          if (!extend) session.current!.anchor = anchor;
          input.setSelectionRange(Math.min(anchor, nearest.offset), Math.max(anchor, nearest.offset), nearest.offset < anchor ? "backward" : "forward");
          input.dispatchEvent(new Event("select", { bubbles: true }));
        } else if (editable) {
          const anchor = extend && typeof session.current?.anchor === "object" && session.current.anchor ? session.current.anchor : nearest;
          if (!extend) session.current!.anchor = anchor;
          window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, nearest.node, nearest.offset);
        }
        schedule();
      },
    };
    const observer = new MutationObserver(schedule);
    observer.observe(field, { subtree: true, childList: true, characterData: true, attributes: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(frame);
    const unsubscribe = surface.subscribe(schedule);
    document.addEventListener("selectionchange", schedule);
    field.addEventListener("input", schedule);
    field.addEventListener("keyup", schedule);
    field.addEventListener("select", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    refresh();
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect(); resize.disconnect(); unsubscribe();
      document.removeEventListener("selectionchange", schedule);
      field.removeEventListener("input", schedule);
      field.removeEventListener("keyup", schedule);
      field.removeEventListener("select", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      mirror?.remove(); session.current = null;
    };
  }, [surface, copy, fieldRef, box, rotated]);

  const dragging = useRef<number | null>(null);
  return <SurfaceEditing.Provider value>
    <div ref={frameRef} data-surface-session="native"
      style={{ position: "absolute", left: 0, top: 0, width: PAGE.w, height: PAGE.h,
        containerType: "size", opacity: 0, pointerEvents: "none" }}>
      {children}
    </div>
    <svg data-surface-session="projected" aria-hidden="true"
      className="absolute inset-0 size-full overflow-visible"
      style={{ pointerEvents: "none", touchAction: "none" }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        dragging.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        session.current?.locate({ x: event.clientX, y: event.clientY }, event.shiftKey, true);
      }}
      onPointerMove={(event) => {
        if (dragging.current !== event.pointerId) return;
        event.preventDefault(); event.stopPropagation();
        session.current?.locate({ x: event.clientX, y: event.clientY }, true);
      }}
      onPointerUp={(event) => {
        if (dragging.current !== event.pointerId) return;
        dragging.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        event.stopPropagation();
      }}
      onPointerCancel={() => { dragging.current = null; }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.preventDefault(); event.stopPropagation();
        session.current?.selectWord();
      }}>
      <path d={geometry.hit} fill="transparent" style={{ pointerEvents: "all", cursor: "text" }} />
      <path d={geometry.selection} fill="rgb(56 189 248 / 38%)" />
      <path d={geometry.caret} fill="#38bdf8">
        <animate attributeName="opacity" values="1;1;0;0" dur="1s" repeatCount="indefinite" />
      </path>
    </svg>
  </SurfaceEditing.Provider>;
}
