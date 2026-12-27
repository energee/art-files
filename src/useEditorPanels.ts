// useEditorPanels.ts — the two panels around the label, Layers and the Settings
// page: whether each is open, what Layers covers on a phone, and the keys that
// close them.
import { useEffect, useRef, useState } from "react";
import { dialogOpen, isTypingTarget } from "@/keys";
import { usePhoneLayout } from "@/usePhoneLayout";
import { useStableCallback } from "@/useStableCallback";

export function useEditorPanels(active: boolean) {
  const { phone, narrow } = usePhoneLayout();
  /** Controlled so View → Layers and the palette can toggle and check it;
   *  ⌘B stays SidebarProvider's guarded listener. Starts closed on a phone,
   *  where it covers the preview; later size changes leave it as it is. */
  const [sidebarOpen, setSidebarOpen] = useState(!phone);
  const layersToggle = useRef<HTMLButtonElement>(null);
  /** Layers is open over the editor on a phone: what it covers leaves the
   *  Tab order and the screen reader (`inert`). The Layers toggle and the
   *  panel stay reachable, so Escape, the toggle and the backdrop still close it. */
  const covered = phone && sidebarOpen;
  /** Close Layers: every close but the Layers command's runs this (Escape,
   *  a row tap, Add layer, and through SidebarProvider's onOpenChange the
   *  backdrop, the toggle and ⌘B).
   *  Focus inside the panel moves to the Layers toggle: the panel goes inert
   *  as it closes, and focus would fall to the page. (The Add layer menu
   *  hands focus to the toggle itself, LayerList's addFocus.) */
  const closeLayers = useStableCallback(() => {
    if (document.activeElement?.closest('[data-slot="sidebar-container"]')) layersToggle.current?.focus();
    setSidebarOpen(false);
  });
  // Escape closes the Layers overlay. Heard on <html> as it bubbles: after
  // React's handlers, so Escape a field, the list's drag or anything else
  // already handled (defaultPrevented) stays theirs; and before the inspector
  // Sheet's listener on the document, which keeps the layer selected for an
  // Escape marked handled (see its onOpenChange). An open menu or list and a
  // modal dialog keep their own Escape too.
  useEffect(() => {
    if (!active || !phone || !sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTypingTarget(e.target) || dialogOpen()) return;
      if (e.target instanceof Element && e.target.closest('[role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      closeLayers();
    };
    const html = document.documentElement;
    html.addEventListener("keydown", onKey);
    return () => html.removeEventListener("keydown", onKey);
  }, [active, phone, sidebarOpen, closeLayers]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Leaving the Settings page from the keyboard, wherever focus is: ⌘, again
  // (the command itself is blocked while the page is up, see
  // SettingsPage.tsx), or Escape unless a field or an open list is using it.
  useEffect(() => {
    if (!settingsOpen || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const comma = e.key === "," && (e.metaKey || e.ctrlKey);
      const target = e.target instanceof Element ? e.target : null;
      const claimed = e.defaultPrevented || isTypingTarget(e.target) || !!target?.closest('[role="listbox"]');
      if (!comma && (e.key !== "Escape" || claimed)) return;
      e.preventDefault();
      setSettingsOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [settingsOpen, active]);
  return {
    phone, narrow, sidebarOpen, setSidebarOpen, layersToggle, covered, closeLayers, settingsOpen, setSettingsOpen,
  };
}
export type EditorPanels = ReturnType<typeof useEditorPanels>;
