// useSheetPress.ts — the label sheet's presses (PreviewCompare.tsx): a press
// on an unlocked layer moves it, a press on a selection tick resizes it, a
// finger's tap picks the layer under it and two taps open a text layer in
// place (the rules are touchPress.ts), and the click a drag leaves behind is
// swallowed. A move or resize reports cumulative deltas to App, which folds
// the gesture into one undo step; cancelLayerGesture undoes it, as Escape, a
// cancelled touch, a starting pinch (useZoomPan) and a hidden preview do.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { LayerBox } from "@/hittestLayers";
import type { EditSurface } from "@/surface";
import { pageDrag, surfaceControl } from "./surfacePress";
import type { ResizeHandle } from "@/model/edit";
import { modsOf, type SelectMods } from "@/selection";
import type { GestureSnap, SnapLines } from "./previewOverlay";
import { extraFinger, foldTap, isTap, stillPress, type Point, type Tap } from "./touchPress";

export function useSheetPress({
  pageElement, boxesById, editing, sessionRef, toolbarRef, endEditing, hitOf, startEditing, selected, onPick, onDrag, onResize, onDragCancel, surface, snapEnabled = true,
}: {
  /** The sheet: its box turns client pixels into label points. */
  pageElement: RefObject<HTMLDivElement | null>;
  surface?: EditSurface;
  boxesById: Map<string, LayerBox>;
  /** The layer open in place, if any. Presses inside it keep native editing. */
  editing: string | null;
  sessionRef: RefObject<HTMLDivElement | null>;
  toolbarRef: RefObject<HTMLDivElement | null>;
  endEditing: () => void;
  /** The layer under the event, null for bare sheet, undefined when it can't tell. */
  hitOf: (e: React.MouseEvent) => string | null | undefined;
  /** Opens a text layer in place on a selected click, double-click or double-tap. */
  startEditing: (e: React.MouseEvent<HTMLDivElement>, id: string) => void;
  selected: readonly string[];
  onPick: (id: string | null, mods: SelectMods) => void;
  onDrag: (id: string, dx: number, dy: number, first: boolean, snapping?: GestureSnap) => SnapLines;
  onResize: (id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean, snapping?: GestureSnap) => SnapLines;
  snapEnabled?: boolean;
  onDragCancel: () => void;
}) {
  // Which lines (if any) the in-flight drag has snapped to, purely to drive
  // the highlights — the drag math itself is App's (snapDelta/moveBy),
  // which reports back what it landed on.
  const [snap, setSnap] = useState<SnapLines>({ x: null, y: null, dx: 0, dy: 0 });

  // The live measurement badge: the layer it hangs off, and the distance
  // travelled (a move) or nothing (a resize, which reads its size off the
  // box the patch just produced). Null when no gesture is running.
  const [readout, setReadout] = useState<{ id: string; moved: { dx: number; dy: number } | null } | null>(null);

  // Drag-to-move: pointerdown on an unlocked layer arms a two-axis drag;
  // crossing the threshold (3px, a finger 10px) starts the gesture
  // (first=true); App folds every move into ONE undo step.
  const drag = useRef<{
    id: string; startClientX: number; startClientY: number;
    delta: (x: number, y: number) => Point; tolerance: Point; pointerId: number; started: boolean; axis: "x" | "y" | null;
  } | null>(null);

  // Drag-to-resize from any selection tick. Its own pointer session
  // (capture on the tick, owned by `pointerId`) so it never competes with
  // the move drag on the wrapper: a tick that takes the press stops its
  // propagation, so the wrapper's move never starts. A press the tick does
  // not take (an extra finger, a finger on any layer) bubbles on as any
  // other press would. A finger resizes only past the tap slop; before
  // that a second finger may pinch (resizeFinger). `last` is its latest point.
  const resize = useRef<{
    id: string; handle: ResizeHandle; pointerId: number; startClientX: number; startClientY: number;
    delta: (x: number, y: number) => Point; tolerance: Point; started: boolean; last: Point;
  } | null>(null);

  // A finished drag still fires a click; swallow it so moving a
  // multi-selection can't collapse it to the grabbed layer (LayerList's
  // suppressClick, the same guard).
  const swallowClick = useRef(false);
  // The last press's pointerType. On touch only our own tap picks (at the
  // lift, under the finger): Chrome's click, aimed elsewhere or after no
  // tap, picks nothing, and its dblclick opens nothing.
  const pressType = useRef("");
  // Finger double-tap (touchPress.ts): where a touch that may be a tap landed.
  const tapFrom = useRef<Point | null>(null);
  // The last tap, for the double-tap counter.
  const lastTap = useRef<Tap | null>(null);
  // A tap opened the in-place session, until the next press.
  const tapOpened = useRef(false);
  // Set only by a real press outside the live field, not by a synthesized
  // click. A drag, cancel, modifier or extra finger must never open text.
  const continueEditing = useRef(false);
  const editPress = useRef<Point | null>(null);
  const editBlocked = useRef(false);

  const space = useRef(false);
  const touches = useRef(new Map<number, { pointerId: number; pointerType: string; clientX: number; clientY: number }>());
  const cameraPress = useRef<{ x: number; y: number } | null>(null);
  const cameraGesture = useRef(false);
  const relayedDown = useRef<Event | null>(null);
  const forwardingOrbit = useRef(false);
  const withheldTouches = useRef(new Set<number>());
  const pinchFrom = useRef(new Map<number, { x: number; y: number }>());
  const ignored = (target: EventTarget | null) =>
    surfaceControl(target, pageElement.current, sessionRef.current, toolbarRef.current);

  function snapTolerance(delta: (x: number, y: number) => Point, x: number, y: number): Point {
    const across = delta(x + 6, y);
    const down = delta(x, y + 6);
    return { x: Math.hypot(across.x, down.x), y: Math.hypot(across.y, down.y) };
  }

  function onHandleDown(e: React.PointerEvent<HTMLSpanElement>, id: string, handle: ResizeHandle) {
    if (extraFinger(e) || e.button !== 0 || surface && (space.current || cameraGesture.current) || ignored(e.target)) return;
    // Chrome aims a finger NEAR a tick at the tick, but the event keeps the
    // finger's own position: on any layer it goes on to the sheet, which
    // moves and picks that layer; only on bare stock does it resize.
    if (e.pointerType === "touch" && hitOf(e)) return;
    const delta = pageDrag(surface, pageElement.current!, e.clientX, e.clientY);
    if (!delta) return;
    e.stopPropagation();
    // A resize is no tap, and breaks a pending double-tap.
    tapFrom.current = null;
    lastTap.current = null;
    resize.current = {
      id, handle, pointerId: e.pointerId, startClientX: e.clientX, startClientY: e.clientY, delta, started: false,
      last: { x: e.clientX, y: e.clientY }, tolerance: snapTolerance(delta, e.clientX, e.clientY),
    };
    if (surface && e.pointerType === "touch") withheldTouches.current.add(e.pointerId);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onHandleMove(e: React.PointerEvent<HTMLSpanElement>) {
    const d = resize.current;
    if (d?.pointerId !== e.pointerId) return;
    d.last = { x: e.clientX, y: e.clientY };
    if (!d.started && stillPress(e.pointerType, { x: d.startClientX, y: d.startClientY }, d.last)) return;
    const first = !d.started;
    d.started = true;
    const delta = d.delta(e.clientX, e.clientY);
    setSnap(onResize(d.id, d.handle, delta.x, delta.y, e.shiftKey, first, { snap: snapEnabled && !e.altKey, tolerance: d.tolerance }));
    setReadout({ id: d.id, moved: null }); // a resize reads its own W x H
  }
  /** The resize's own pointer lifting ends it; its cancel reverts it like
   *  Escape. Every lift goes on to the sheet and the pane: a pinch may hold
   *  the resize's finger, and a finger on a layer that onHandleDown handed to
   *  the sheet ends its move there. */
  function onHandleUp(e: React.PointerEvent<HTMLSpanElement>) {
    if (resize.current?.pointerId !== e.pointerId) return;
    if (e.type === "pointercancel") { cancelLayerGesture(); return; }
    swallowClick.current ||= resize.current.started;
    resize.current = null;
    setSnap({ x: null, y: null, dx: 0, dy: 0 });
    setReadout(null);
  }

  /** Capture phase, so every press starts afresh: no swallow left armed by a
   *  drag whose click never came (a moved touch sends none) eats its click; a
   *  first finger starts a tap unless a session is open (an extra one ends
   *  it: endTap). */
  function onPointerDownCapture(e: React.PointerEvent<HTMLDivElement>) {
    if (forwardingOrbit.current) return;
    // A new deliberate press, including one inside the field, ends suppression
    // of the opening tap's compatibility mouse events.
    tapOpened.current = false;
    // Portals retain React ancestry but are not part of the camera or sheet.
    if (ignored(e.target)) return;
    if (surface) {
      if (e.pointerType === "touch") {
        if (touches.current.size >= 2 || resize.current?.started) {
          e.stopPropagation();
          return;
        }
        touches.current.set(e.pointerId, { pointerId: e.pointerId, pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY });
        if (touches.current.size > 1) {
          tapFrom.current = null;
          lastTap.current = null;
          editBlocked.current = true;
          swallowClick.current = true;
          if (withheldTouches.current.size) {
            // Match the flat sheet: a second fingertip brushing the screen
            // is not a pinch. Keep the first gesture until either moves.
            for (const p of touches.current.values()) pinchFrom.current.set(p.pointerId, { x: p.clientX, y: p.clientY });
            e.currentTarget.setPointerCapture(e.pointerId);
            e.stopPropagation();
            return;
          }
        }
      }
      cameraGesture.current = space.current || e.button !== 0 || touches.current.size > 1;
      cameraPress.current = { x: e.clientX, y: e.clientY };
      if (cameraGesture.current) {
        swallowClick.current = true;
        tapFrom.current = null;
        continueEditing.current = false;
        editBlocked.current = true;
        // Overlay ticks are outside the canvas, but space and right-drag still
        // belong to the camera. Native pointer capture carries later events.
        const canvas = pageElement.current?.querySelector("canvas");
        if (canvas && e.target !== canvas) {
          forwardingOrbit.current = true;
          try {
            canvas.dispatchEvent(new PointerEvent("pointerdown", {
              pointerId: e.pointerId, pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY,
              button: e.button, buttons: e.buttons, isPrimary: e.isPrimary, bubbles: false,
              shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
            }));
          } finally { forwardingOrbit.current = false; }
        }
        return;
      }
    }
    swallowClick.current = false;
    pressType.current = e.pointerType;
    if (!extraFinger(e)) {
      const native = e.target instanceof Node && !!sessionRef.current?.contains(e.target);
      editPress.current = { x: e.clientX, y: e.clientY };
      editBlocked.current = e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey;
      continueEditing.current = !!editing && !native;
      if (continueEditing.current) endEditing();
      tapFrom.current = e.pointerType === "touch" && !native ? { x: e.clientX, y: e.clientY } : null;
    }
    if (surface && e.target instanceof HTMLCanvasElement && hitOf(e)) {
      // Focus the sheet for arrow nudges, not OrbitControls' keyboard region.
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      // React capture runs before the canvas's native OrbitControls listener.
      // Relay our bubble work before stopping native traversal to the canvas.
      onPointerDown(e);
      relayedDown.current = e.nativeEvent;
      if (e.pointerType === "touch") withheldTouches.current.add(e.pointerId);
      e.nativeEvent.stopPropagation();
    }
  }
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (relayedDown.current === e.nativeEvent) return;
    if (extraFinger(e) || e.button !== 0 || ignored(e.target)
      || surface && (space.current || cameraGesture.current)) return;
    const id = hitOf(e);
    if (!id) return; // bare sheet, or no source to hit-test
    const target = boxesById.get(id);
    if (!target || target.locked) return; // locked, or draws nothing
    const delta = pageDrag(surface, pageElement.current!, e.clientX, e.clientY);
    if (!delta) return;
    drag.current = {
      id, startClientX: e.clientX, startClientY: e.clientY,
      delta, pointerId: e.pointerId, started: false, axis: null, tolerance: snapTolerance(delta, e.clientX, e.clientY),
    };
    if (surface && e.pointerType === "touch") withheldTouches.current.add(e.pointerId);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const at = { x: e.clientX, y: e.clientY };
    if (editPress.current && !stillPress(e.pointerType, editPress.current, at)) editBlocked.current = true;
    if (tapFrom.current && !isTap(tapFrom.current, at)) tapFrom.current = null; // past the slop once is no tap
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.started && stillPress(e.pointerType, { x: d.startClientX, y: d.startClientY }, at)) return; // no undo step
    const first = !d.started;
    d.started = true;
    let { x: dx, y: dy } = d.delta(e.clientX, e.clientY);
    // Pick the axis once while Shift is held; releasing restores free motion.
    if (e.shiftKey) {
      d.axis ??= Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      if (d.axis === "x") dy = 0; else dx = 0;
    } else d.axis = null;
    // The drag swallows its click. Select on movement, keeping a grabbed group intact.
    if (first && !selected.includes(d.id)) onPick(d.id, {});
    const snapped = onDrag(d.id, dx, dy, first, { snap: snapEnabled && !e.altKey, tolerance: d.tolerance });
    setSnap(snapped);
    setReadout({ id: d.id, moved: { dx: snapped.dx, dy: snapped.dy } });
  }
  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (ignored(e.target) || surface && cameraGesture.current) return;
    if (extraFinger(e)) return; // an ignored finger's lift ends nothing
    if (e.pointerType === "touch") {
      const from = tapFrom.current;
      tapFrom.current = null;
      const hit = from && !drag.current?.started && isTap(from, { x: e.clientX, y: e.clientY }) ? hitOf(e) : undefined;
      if (hit !== undefined) onPick(hit, {}); // under the finger, not the click
      const { open, last } = foldTap(lastTap.current, hit ?? null, e.timeStamp);
      lastTap.current = last;
      if ((open || continueEditing.current) && hit && !editBlocked.current
        && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        tapOpened.current = true;
        startEditing(e, hit);
      }
    }
    swallowClick.current ||= !!drag.current?.started;
    drag.current = null;
    setSnap({ x: null, y: null, dx: 0, dy: 0 });
    setReadout(null);
  }
  function onClick(e: React.MouseEvent<HTMLDivElement>) {
    if (ignored(e.target)) return;
    if (swallowClick.current || pressType.current === "touch" || surface && (space.current || cameraGesture.current)) {
      swallowClick.current = false;
      return;
    }
    const id = hitOf(e);
    if (id === undefined) return;
    const mods = modsOf(e);
    // A second deliberate click can put the caret exactly where the user
    // wants it, even after selecting from Layers. A drag never reaches here.
    if (id && !editBlocked.current && (continueEditing.current || (selected.length === 1 && selected[0] === id && !editing))
      && !mods.shift && !mods.toggle && !e.altKey && e.button === 0 && !e.defaultPrevented) {
      if (continueEditing.current) onPick(id, mods);
      continueEditing.current = false;
      startEditing(e, id);
    } else {
      onPick(id, mods);
    }
  }
  // Mouse and pen only: on touch the tap counter (onPointerUp) decides, and
  // Chrome's own dblclick, sent past our slop and window, is ignored. An open
  // session ignores it too: on a desktop the click-away has closed it by then.
  function onDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const id = ignored(e.target) || swallowClick.current || surface && (space.current || cameraGesture.current)
      || editing || pressType.current === "touch" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey
      ? undefined : hitOf(e);
    if (id) startEditing(e, id);
  }
  // The mousedowns Chrome sends after the tap that opened the field would blur it
  // (off the field) or select a word (on it, as a double-click): the field opens with a caret.
  function onMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    if (tapOpened.current) e.preventDefault();
  }
  // A cancelled press (an incoming call, the OS taking the touch) puts the
  // layer back, as Escape and a starting pinch do; an ignored extra finger's
  // cancel leaves the first finger's gesture alone.
  function onPointerCancel(e: React.PointerEvent<HTMLDivElement>) {
    if (!extraFinger(e)) {
      editBlocked.current = true;
      cancelLayerGesture();
    }
  }

  function onPointerMoveCapture(e: React.PointerEvent<HTMLDivElement>) {
    if (!surface || ignored(e.target)) return;
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, {
      pointerId: e.pointerId, pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY,
    });
    const from = pinchFrom.current.get(e.pointerId);
    if (from && !isTap(from, { x: e.clientX, y: e.clientY })) {
      // OrbitControls didn't receive either down. Seed it at the current
      // midpoint (no jump); transfer both captures, including a tick's.
      const canvas = pageElement.current?.querySelector("canvas");
      if (!canvas) return;
      cancelLayerGesture();
      cameraGesture.current = true;
      pinchFrom.current.clear();
      withheldTouches.current.clear();
      forwardingOrbit.current = true;
      try {
        for (const p of touches.current.values()) {
          canvas.setPointerCapture(p.pointerId);
          canvas.dispatchEvent(new PointerEvent("pointerdown", {
            ...p, buttons: 1, button: 0, isPrimary: p.pointerId === touches.current.keys().next().value,
          }));
        }
      } finally { forwardingOrbit.current = false; }
      return;
    }
    if (cameraPress.current && !drag.current && !resize.current
      && !stillPress(e.pointerType, cameraPress.current, { x: e.clientX, y: e.clientY })) {
      cameraGesture.current = true;
      swallowClick.current = true;
      tapFrom.current = null;
      editBlocked.current = true;
    }
  }
  function onPointerUpCapture(e: React.PointerEvent<HTMLDivElement>) {
    if (!surface) return;
    if (e.pointerType === "touch" && !touches.current.delete(e.pointerId)) return;
    pinchFrom.current.clear();
    withheldTouches.current.delete(e.pointerId);
    cameraPress.current = null;
    // Keep cameraGesture through the trailing click; the next down resets it.
  }

  // Held in a ref so cancelLayerGesture keeps one identity: App passes a new
  // onDragCancel every render, and PreviewCompare's no-source effect must not
  // re-run (and render again) on each of them.
  const onDragCancelRef = useRef(onDragCancel);
  onDragCancelRef.current = onDragCancel;
  /** Undo the single step the move or resize opened (if any) and drop the
   *  in-flight session so a further pointermove can't resume it. True when
   *  it undid a started gesture. */
  const cancelLayerGesture = useCallback((): boolean => {
    const started = !!(drag.current?.started || resize.current?.started);
    if (started) onDragCancelRef.current();
    drag.current = null;
    resize.current = null;
    tapFrom.current = null;
    continueEditing.current = false;
    setSnap({ x: null, y: null, dx: 0, dy: 0 });
    setReadout(null);
    return started;
  }, []);

  // Escape mid-drag cancels it, the same path a starting pinch takes
  // (cancelLayerGesture). Capture phase + preventDefault marks the Escape as
  // spent before the inspector Sheet's document listener sees it, so
  // cancelling a drag doesn't also close the inspector and deselect (App's
  // Sheet onOpenChange, #117).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code === "Space" && !(e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) {
        space.current = true;
      }
      if (e.key !== "Escape" || !cancelLayerGesture()) return;
      e.preventDefault();
      swallowClick.current = true;
    }
    function onKeyUp(e: KeyboardEvent) { if (e.code === "Space") space.current = false; }
    function onBlur() {
      space.current = false;
      touches.current.clear();
      withheldTouches.current.clear();
      pinchFrom.current.clear();
      cancelLayerGesture();
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [cancelLayerGesture]);

  /** PreviewCompareHandle's press members (see their docs there), one
   *  identity for the editor's life: they read refs only. */
  const gesture = useMemo(() => ({
    layerGestureArmed: () => !!(drag.current || resize.current),
    cancelLayerGesture,
    endTap: () => { tapFrom.current = null; continueEditing.current = false; editBlocked.current = true; },
    resizeFinger: () => {
      const d = resize.current;
      return d && { pointerId: d.pointerId, ...d.last, started: d.started };
    },
  }), [cancelLayerGesture]);

  return {
    snap, readout, cancelLayerGesture, gesture,
    /** The sheet's pointer and click handlers. */
    sheet: {
      onClick, onDoubleClick, onPointerDownCapture, onPointerDown, onPointerMove, onPointerUp, onMouseDown, onPointerCancel,
      onPointerMoveCapture, onPointerUpCapture, onPointerCancelCapture: onPointerUpCapture,
    },
    /** A selection tick's resize handlers. */
    tick: (id: string, handle: ResizeHandle) => ({
      onPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => onHandleDown(e, id, handle),
      onPointerMove: onHandleMove,
      onPointerUp: onHandleUp,
      onPointerCancel: onHandleUp,
    }),
  };
}
