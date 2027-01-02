import { useEffect, useRef, type Dispatch, type PointerEvent, type ReactNode, type SetStateAction } from "react";
import { cn } from "@/lib/utils";

export type ComparisonLayout = "side" | "difference" | "wipe";
export interface ComparisonNavigation { zoom: number; x: number; y: number }
export const fittedComparison: ComparisonNavigation = { zoom: 1, x: 0, y: 0 };

export function constrainComparisonNavigation(value: ComparisonNavigation): ComparisonNavigation {
  const zoom = Math.max(1, Math.min(8, value.zoom));
  const limit = (zoom - 1) / 2;
  return { zoom, x: Math.max(-limit, Math.min(limit, value.x)), y: Math.max(-limit, Math.min(limit, value.y)) };
}

interface Props {
  navigation: ComparisonNavigation;
  onNavigate: Dispatch<SetStateAction<ComparisonNavigation>>;
  label: string;
  description?: string;
  className?: string;
  tabIndex?: number;
  wipe?: number;
  onWipe?: (value: number) => void;
  children: ReactNode;
}

/** The same normalized navigation drives every viewport, regardless of size. */
export function ComparisonViewport({ navigation, onNavigate, label, description, className, tabIndex = 0, wipe, onWipe, children }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const releasePointer = (event: PointerEvent) => pointers.current.delete(event.pointerId);
  useEffect(() => {
    const viewport = host.current!;
    function wheel(event: WheelEvent) {
      const value = navigationRef.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = viewport.getBoundingClientRect();
        const zoom = Math.max(1, Math.min(8, value.zoom * Math.exp(-event.deltaY * 0.01)));
        const ratio = zoom / value.zoom;
        const x = rect.width ? (event.clientX - rect.left) / rect.width - 0.5 : 0;
        const y = rect.height ? (event.clientY - rect.top) / rect.height - 0.5 : 0;
        onNavigate(constrainComparisonNavigation({ zoom, x: x - (x - value.x) * ratio, y: y - (y - value.y) * ratio }));
      } else if (value.zoom > 1) {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
        onNavigate(constrainComparisonNavigation({ ...value, x: value.x - event.deltaX * unit / (viewport.clientWidth || 1), y: value.y - event.deltaY * unit / (viewport.clientHeight || 1) }));
      }
    }
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
  }, [onNavigate]);

  return <div ref={host} data-comparison-viewport="" role="region" aria-label={label} aria-describedby={description} tabIndex={tabIndex}
    className={cn("relative min-h-32 overflow-hidden rounded-md border outline-offset-2 focus-visible:ring-2 focus-visible:ring-ring", className)}
    style={{ touchAction: navigation.zoom > 1 ? "none" : "pan-y", cursor: navigation.zoom > 1 ? "grab" : undefined }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
      const value = navigation;
      let next: ComparisonNavigation;
      switch (event.key) {
        case "+": case "=": next = { ...value, zoom: value.zoom * 1.25 }; break;
        case "-": next = { ...value, zoom: value.zoom / 1.25 }; break;
        case "0": case "Home": next = fittedComparison; break;
        case "ArrowLeft": next = { ...value, x: value.x + 0.1 }; break;
        case "ArrowRight": next = { ...value, x: value.x - 0.1 }; break;
        case "ArrowUp": next = { ...value, y: value.y + 0.1 }; break;
        case "ArrowDown": next = { ...value, y: value.y - 0.1 }; break;
        default: return;
      }
      event.preventDefault();
      onNavigate(constrainComparisonNavigation(next));
    }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }}
    onPointerMove={event => {
      const previous = pointers.current.get(event.pointerId);
      if (!previous) return;
      const next = { x: event.clientX, y: event.clientY };
      const other = pointers.current.size > 1
        ? [...pointers.current].find(([id]) => id !== event.pointerId)?.[1]
        : undefined;
      pointers.current.set(event.pointerId, next);
      if (!other && navigation.zoom === 1) return;
      const width = event.currentTarget.clientWidth || 1;
      const height = event.currentTarget.clientHeight || 1;
      const rect = other && event.currentTarget.getBoundingClientRect();
      onNavigate(value => {
        let zoom = value.zoom;
        let x = value.x + (next.x - previous.x) / width;
        let y = value.y + (next.y - previous.y) / height;
        if (other && rect) {
          const distance = Math.hypot(previous.x - other.x, previous.y - other.y);
          if (distance > 0) zoom *= Math.hypot(next.x - other.x, next.y - other.y) / distance;
          const anchorX = ((previous.x + other.x) / 2 - rect.left) / width - 0.5;
          const anchorY = ((previous.y + other.y) / 2 - rect.top) / height - 0.5;
          const ratio = Math.max(1, Math.min(8, zoom)) / value.zoom;
          x = anchorX - (anchorX - value.x) * ratio + (next.x - previous.x) / width / 2;
          y = anchorY - (anchorY - value.y) * ratio + (next.y - previous.y) / height / 2;
        }
        return constrainComparisonNavigation({ zoom, x, y });
      });
    }} onPointerUp={releasePointer} onPointerCancel={releasePointer} onLostPointerCapture={releasePointer}>
    {children}
    {wipe !== undefined && onWipe && <div aria-hidden="true" className="absolute inset-y-0 w-11 -translate-x-1/2 cursor-ew-resize touch-none"
      style={{ left: `${wipe}%` }}
      onPointerDown={event => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        event.stopPropagation();
        const rect = event.currentTarget.parentElement!.getBoundingClientRect();
        if (rect.width) onWipe(Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100)));
      }}
      onPointerUp={event => { event.stopPropagation(); event.currentTarget.releasePointerCapture(event.pointerId); }}>
      <span className="absolute inset-y-0 left-1/2 border-l-2 border-primary" />
    </div>}
  </div>;
}
