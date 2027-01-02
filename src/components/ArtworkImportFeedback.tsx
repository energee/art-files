import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import type { ArtworkImport } from "@/useDocumentArtwork";

/** Shared by the inspector and window-drop feedback, including touch layouts. */
export function ArtworkImportFeedback({ state, showResolution = true }: { state: ArtworkImport; showResolution?: boolean }) {
  const { t } = useTranslation();
  const pending = state.phase !== "ready" && state.phase !== "error";
  let message = state.error;
  switch (state.phase) {
    case "reading": message = t("Reading {{name}}…", { name: state.name }); break;
    case "decoding": message = t("Decoding {{name}}…", { name: state.name }); break;
    case "preparing": message = t("Preparing preview for {{name}}…", { name: state.name }); break;
    case "ready": message = t("Loaded {{name}}.", { name: state.name }); break;
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs [overflow-wrap:anywhere]" aria-busy={pending}>
      <span className={cn(state.phase === "error" && "text-destructive-text")}>{message}</span>
      {pending && <span className="text-muted-foreground">
        {state.previousName
          ? t("{{name}} remains in use until the new artwork is ready.", { name: state.previousName })
          : t("Artwork is not applied until loading finishes.")}
      </span>}
      {state.phase === "error" && <span className="text-muted-foreground">
        {state.previousName
          ? t("Kept {{name}}. Choose another file to retry.", { name: state.previousName })
          : t("No artwork was applied. Choose another file to retry.")}
      </span>}
      {showResolution && state.phase === "ready" && (state.pixels || state.vector) && <span className="text-muted-foreground">
        {state.pixels
          ? t("{{width}} × {{height}} px", { width: state.pixels.w, height: state.pixels.h })
          : t("Vector artwork")}
      </span>}
    </div>
  );
}
