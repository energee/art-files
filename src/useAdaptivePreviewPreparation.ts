import { useEffect, useRef, useState } from "react";
import { dialogOpen, isTypingTarget } from "@/keys";
import { useStableCallback } from "@/useStableCallback";

type PreviewMode = "flat" | "can" | "pack";
type Usage = { mode: PreviewMode; visits: number; lastUsed: number; lastCounted: number };
const USAGE_KEY = "lolev-preview-usage";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const VISIT_GAP_MS = 30 * 60 * 1000;
const REQUIRED_VISITS = 3;

// This optional, device-local hint never changes the selected view or a label.
// Separate sustained visits teach it; toggling through three modes does not.
function readUsage(now: number): Usage | null {
  try {
    const value = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "null") as Usage | null;
    if (!value || !["flat", "can", "pack"].includes(value.mode)
      || !Number.isInteger(value.visits) || value.visits < 1 || value.visits > REQUIRED_VISITS
      || !Number.isFinite(value.lastUsed) || value.lastUsed < 0 || value.lastUsed > now
      || !Number.isFinite(value.lastCounted) || value.lastCounted < 0 || value.lastCounted > value.lastUsed) return null;
    const visits = value.visits - Math.floor((now - value.lastUsed) / WEEK_MS);
    return visits > 0 ? { ...value, visits } : null;
  } catch {
    // Unavailable storage or an invalid hint leaves explicit entry untouched.
    return null;
  }
}

function rememberVisit(mode: PreviewMode) {
  const now = Date.now();
  const previous = readUsage(now);
  const count = !previous || now - previous.lastCounted >= VISIT_GAP_MS;
  const usage: Usage = {
    mode, lastUsed: now,
    visits: Math.min(REQUIRED_VISITS, (previous?.visits ?? 0) + Number(count)),
    lastCounted: count ? now : previous!.lastCounted,
  };
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(usage));
  } catch (error) {
    console.warn("Could not remember 3D preview usage:", error);
  }
}

const inForeground = () => document.visibilityState === "visible" && document.hasFocus();

/** One opportunistic warm-up per editor, through the same bounded preparation
 * and parking path as hover. No reads or imports on the initial label path. */
export function useAdaptivePreviewPreparation({ active, ready, mode, revision, prepare, cancel }: {
  active: boolean;
  ready: boolean;
  mode: PreviewMode | null;
  /** A document, source or render-setting change invalidates pending work. */
  revision: unknown;
  prepare: (mode: PreviewMode) => void;
  cancel: () => void;
}) {
  const [foreground, setForeground] = useState(inForeground);
  const attempted = useRef(false);
  const stopPending = useRef<(() => void) | undefined>(undefined);
  const stopIdle = useStableCallback(() => stopPending.current?.());

  useEffect(() => {
    if (!active) return;
    const update = () => {
      if (!inForeground()) {
        stopIdle();
        cancel();
      }
      setForeground(inForeground());
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [active, cancel, stopIdle]);

  useEffect(() => {
    if (!active || !ready || !foreground || !mode) return;
    // A stray visit, or a mode passed through on the way to another, is not
    // evidence of regular use. Hidden/background time does not qualify.
    const timer = window.setTimeout(() => {
      if (inForeground()) rememberVisit(mode);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [active, ready, foreground, mode]);

  useEffect(() => {
    // An explicit entry already created or parked this editor's scene.
    if (mode) attempted.current = true;
    cancel();
    if (!active || !ready || !foreground || mode) return;
    let quietTimer: number | undefined;
    let idle: number | undefined;
    let generation = 0;
    const clear = () => {
      generation++;
      window.clearTimeout(quietTimer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      idle = undefined;
    };
    stopPending.current = clear;
    const schedule = () => {
      clear();
      cancel();
      if (attempted.current) return;
      const ticket = generation;
      // Leave the label's first paint alone, and wait for a quiet interval
      // after any input. WebKit without requestIdleCallback uses a later task.
      quietTimer = window.setTimeout(() => {
        const run = () => {
          idle = undefined;
          if (ticket !== generation || document.readyState === "loading" || !inForeground()
            || dialogOpen() || isTypingTarget(document.activeElement)) return;
          // Make one idle decision, including a cold decision for 2D-only
          // operators, rather than rereading storage after every later input.
          attempted.current = true;
          const usage = readUsage(Date.now());
          if (!usage || usage.visits < REQUIRED_VISITS) return;
          prepare(usage.mode);
        };
        if (typeof window.requestIdleCallback === "function") {
          idle = window.requestIdleCallback(run);
        } else quietTimer = window.setTimeout(run, 250);
      }, 1500);
    };
    schedule();
    const events = ["pointerdown", "keydown", "beforeinput", "input", "wheel", "focusin", "readystatechange"] as const;
    for (const event of events) document.addEventListener(event, schedule, { capture: true, passive: true });
    return () => {
      clear();
      stopPending.current = undefined;
      cancel();
      for (const event of events) document.removeEventListener(event, schedule, true);
    };
  }, [active, ready, foreground, mode, revision, prepare, cancel]);

  // Explicit hover/focus owns the shared preparation path from this point;
  // an old idle callback must not replace its selected subject.
  return stopIdle;
}
