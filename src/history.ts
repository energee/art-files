// history.ts — undo/redo state for the label config.
//
// A drop-in replacement for useState: the setter accepts the same value-or-
// updater argument, and every accepted change pushes the previous value onto
// an undo stack. Only the config goes through here — loaded texture/mask
// files and the transient preview state are deliberately outside it, so undo
// never re-runs an image decode. Their wells' X offers its own Undo instead
// (App.tsx clearLoaded, #426). An image layer's art isn't in the entries either,
// only its asset id; App.tsx keeps the bytes for as long as an entry names them.
import { useCallback, useRef, useState } from "react";

// Consecutive edits closer together than this collapse into one undo step, so
// a drag on a ScrubField is one ⌘Z rather than sixty.
const COALESCE_MS = 500;
// Cap on stack depth, which bounds a long session. Edits are copy-on-write, so
// an entry holds only what its edit changed and shares the rest with its
// neighbours.
const LIMIT = 100;

export type Stacks<T> = { past: T[]; present: T; future: T[] };
/** How `useHistory`'s setter groups an edit into undo steps, overriding its
 *  timing window:
 *  - boolean — the caller tracks its own session: the preview's inline text
 *    editor passes false on the first update (open a step) and true on the
 *    rest (fold in). False alone keeps an edit out of the step before it.
 *  - string — a session key (an inspector field's id, a canvas gesture's key):
 *    folds only into a step the SAME key opened with the immediately preceding
 *    edit, so a field's typing is one step however slowly the user types, yet
 *    never merges into an unrelated earlier edit (#73). An unkeyed edit
 *    straight after a keyed session opens its own step too, whatever the
 *    timing. */
export type Coalesce = boolean | string;

/** Establish a new document boundary: the value becomes current and neither
 *  project can reach the other through undo or redo. */
export function resetTo<T>(present: T): Stacks<T> {
  return { past: [], present, future: [] };
}

// The three transitions, pure and exported so the stack behaviour is testable
// without a DOM renderer. `coalesce` folds the new value into the current
// step instead of opening a new one; the caller owns the timing decision.
export function pushed<T>(s: Stacks<T>, value: T, coalesce: boolean): Stacks<T> {
  if (Object.is(value, s.present)) return s;
  // Coalescing keeps `past` as-is, which discards the intermediate value and
  // leaves the pre-drag config on top of the stack.
  const past = coalesce && s.past.length > 0 ? s.past : [...s.past, s.present].slice(-LIMIT);
  return { past, present: value, future: [] };
}

export function undone<T>(s: Stacks<T>): Stacks<T> {
  if (s.past.length === 0) return s;
  return {
    past: s.past.slice(0, -1),
    present: s.past[s.past.length - 1],
    future: [s.present, ...s.future],
  };
}

export function redone<T>(s: Stacks<T>): Stacks<T> {
  if (s.future.length === 0) return s;
  return { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1) };
}

/** Select a retained state by its chronological index, preserving every redo
 * step until an actual edit replaces that branch. The values remain the same
 * objects, including master-switch boundary keys and shared artwork ids. */
export function jumped<T>(s: Stacks<T>, index: number): Stacks<T> {
  const current = s.past.length;
  if (!Number.isInteger(index) || index < 0 || index > current + s.future.length || index === current) return s;
  if (index < current) {
    return {
      past: s.past.slice(0, index),
      present: s.past[index],
      future: [...s.past.slice(index + 1), s.present, ...s.future],
    };
  }
  const ahead = index - current - 1;
  return {
    past: [...s.past, s.present, ...s.future.slice(0, ahead)],
    present: s.future[ahead],
    future: s.future.slice(ahead + 1),
  };
}

// `initial` takes a value or a lazy initializer, same as useState.
export function useHistory<T>(initial: T | (() => T)) {
  const [h, setH] = useState<Stacks<T>>(() =>
    resetTo(typeof initial === "function" ? (initial as () => T)() : initial));
  // Timestamp of the last accepted edit, for the coalescing window above.
  const lastEdit = useRef(0);
  // Session key of the last edit (see `set`); null after any unkeyed edit,
  // undo, redo, or reset, so the next keyed edit always opens a fresh step.
  const lastKey = useRef<string | null>(null);

  // `coalesce`, when given, overrides the timing window — see `Coalesce`.
  const set = useCallback((next: T | ((current: T) => T), coalesce?: Coalesce) => {
    // Decided outside the updater: StrictMode double-invokes updaters, and a
    // ref write in there would make the second call see its own key.
    const keyed = typeof coalesce === "string";
    const sameKey = keyed && lastKey.current === coalesce;
    // An unkeyed edit straight after a field session must not fold into that
    // field's step via the timing window: one ⌘Z would revert both.
    const afterKeyed = lastKey.current !== null;
    lastKey.current = keyed ? coalesce : null;
    setH((s) => {
      const value = typeof next === "function" ? (next as (c: T) => T)(s.present) : next;
      // ponytail: reading the clock inside the updater is impure, but the
      // only cost of a double-invoke under StrictMode is one coalesced step.
      const now = performance.now();
      const fold = keyed
        ? sameKey
        : coalesce ?? (!afterKeyed && now - lastEdit.current < COALESCE_MS);
      if (!Object.is(value, s.present)) lastEdit.current = now;
      return pushed(s, value, fold);
    });
  }, []);

  const undo = useCallback(() => {
    // Break the coalescing window: the next edit after an undo must start a
    // fresh step, never merge into the one we just stepped back over.
    lastEdit.current = -Infinity;
    lastKey.current = null;
    setH(undone);
  }, []);

  const redo = useCallback(() => {
    lastEdit.current = -Infinity;
    lastKey.current = null;
    setH(redone);
  }, []);

  /** Whether the latest step is still `key`'s: false once any other edit, an
   *  undo, a redo or a reset came after it, or if `key` never opened one. */
  const ownsStep = useCallback((key: string) => lastKey.current === key, []);

  const jump = useCallback((index: number) => {
    lastEdit.current = -Infinity;
    lastKey.current = null;
    setH(s => jumped(s, index));
  }, []);

  const reset = useCallback((value: T) => {
    lastEdit.current = -Infinity;
    lastKey.current = null;
    setH(resetTo(value));
  }, []);

  return {
    value: h.present,
    /** The stacks either side of `value`: every other state undo or redo can
     *  reach. */
    past: h.past,
    future: h.future,
    set,
    undo,
    redo,
    jump,
    reset,
    ownsStep,
    canUndo: h.past.length > 0,
    canRedo: h.future.length > 0,
  };
}
