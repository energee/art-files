// SettingsPage.tsx — the Settings page: the app's own settings, shown over the
// workspace, which stays mounted underneath. Its groups are in the sidebar
// (SettingsNav.tsx) and its fields in RenderSettings.tsx. useEditorPanels.ts
// holds whether it is open.
import { lazy, Suspense } from "react";
import { loadFailedMessage } from "@/components/LazyDialog";
import { t as translate, useCachedT } from "@/i18n";
import type { RenderSettings } from "@/settings";

// The page is opened rarely, so its fields load on first open, not with the
// editor (#410). A chunk that fails to load says so where the page would have
// opened instead of unmounting the editor and its unsaved edits.
const RenderSettingsFields = lazy<typeof import("@/components/RenderSettings").RenderSettings>(() => import("@/components/RenderSettings").then(
  (m) => ({ default: m.RenderSettings }),
  (err: unknown) => ({
    default: () => <p className="text-xs text-destructive-text">{loadFailedMessage(translate("Settings"), err)}</p>,
  })));

/** Focus once when the lazy settings fields mount, not on each settings edit. */
function focusSettings(el: HTMLDivElement | null): void {
  el?.querySelector<HTMLElement>("button, input, [tabindex]")?.focus();
}

export function SettingsPage({ active, render, onRenderChange }: {
  /** Hidden with its tab, not closed. */
  active: boolean;
  render: RenderSettings;
  onRenderChange: (render: RenderSettings) => void;
}) {
  const t = useCachedT();
  return (
    // The dialog-content marker is what dialogOpen() looks for: while the
    // page is up, the ⌘ commands, bare keys and arrow nudge leave the
    // label behind it alone, as they did behind the Settings dialog.
    // That also blocks ⌘, itself, so useEditorPanels.ts closes the page on
    // Escape and ⌘,.
    <section data-settings-page data-slot="dialog-content" aria-label={t("Settings")} hidden={!active}
      className="absolute inset-0 z-10 overflow-y-auto border-l border-sidebar-border bg-background">
      <Suspense fallback={null}>
        {/* Inside the Suspense so it mounts with the fields: the page
            opens focused on its first field. */}
        <div className="mx-auto flex w-full max-w-md flex-col gap-6 p-6"
          ref={focusSettings}>
          <h1 className="text-sm font-medium">{t("Settings")}</h1>
          <RenderSettingsFields value={render} onChange={onRenderChange} />
        </div>
      </Suspense>
    </section>
  );
}
