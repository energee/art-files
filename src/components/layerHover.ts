// layerHover.ts — the layer under the pointer, shared by the canvas outline
// and the Layers rows, held outside React state so hovering never re-renders
// the editor or touches the document.
import { useSyncExternalStore } from "react";
import { skipSubscribe } from "@/useViewPrefs";

/** One per document, like the live zoom transform. Moving across the artwork
 *  updates the outline and matching rows, not the document or its history. */
export interface LayerHover {
  get(): string | null;
  set(id: string | null): void;
  subscribe(notify: () => void): () => void;
}

export function createLayerHover(): LayerHover {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(id: string | null) {
      if (current === id) return;
      current = id;
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

export const useHoveredLayer = (hover?: LayerHover) =>
  useSyncExternalStore(hover?.subscribe ?? skipSubscribe, () => hover?.get() ?? null);
export const useRowHovered = (hover: LayerHover | undefined, id: string) =>
  useSyncExternalStore(hover?.subscribe ?? skipSubscribe, () => hover?.get() === id);
