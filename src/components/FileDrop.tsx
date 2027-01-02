// FileDrop.tsx — react-dropzone drag target with a named Browse action,
// checkerboard thumbnail and inline error text. Its X clears at once,
// with an Undo action or document-undo hint in the emptied well (#426).
import { useId, useRef, useState } from "react";
import { useDropzone, type Accept } from "react-dropzone";
import { ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { shortcutLabel } from "@/keys";
import { cn } from "@/lib/utils";
import { getLanguage, useTranslation } from "@/i18n";
import type { ArtworkImport } from "@/useDocumentArtwork";
import { ArtworkImportFeedback } from "@/components/ArtworkImportFeedback";

// The classic light transparency checker, deliberately NOT theme-tinted: a
// dark checker made black art invisible in the dark UI. Light grey + white
// squares keep both black and white artwork visible, whatever the theme.
const CHECKER =
  "repeating-conic-gradient(#c9c9c9 0% 25%, #f2f2f2 0% 50%) 0 0 / 12px 12px";

/** Marks a field drop target. AssetDropOverlay's window listener yields to
 *  any element carrying it — shared so a rename can't break the yield rule. */
export const FILE_DROP_ATTR = "data-file-drop";

export function FileDrop(props: {
  browseId?: string;
  label: string;
  accept: Accept;
  fileName?: string;
  previewUrl?: string;
  pixels?: { w: number; h: number };
  vector?: boolean;
  importStatus?: ArtworkImport;
  onFile: (f: File) => void;
  /** Removes the loaded file. The X only renders while a file is loaded
   *  AND a handler is given, so drops without one look as before. Return an
   *  undo when the clear is NOT in the document history (the texture and
   *  mask slots): the well offers it as an Undo button. Return nothing when
   *  it is, and the note names ⌘Z instead. */
  onClear?: () => (() => void) | void;
}) {
  const { t } = useTranslation();
  // The rejection belongs to the file shown when it happened: once another
  // file loads (by the window overlay, Open, or Remove) it no longer applies.
  const [rejection, setRejection] = useState<{ text: string; shown?: string } | null>(null);
  /** The file the X just removed, and the caller's undo if it gave one.
   *  Shown only while the well stays empty: a drop, an Open or an undo that
   *  fills it makes the note moot. */
  const [cleared, setCleared] = useState<{ name: string; undo?: () => void } | null>(null);
  // A file loading AFTER the clear retires the note for good, so a later
  // empty well (an Open without this asset) never revives a stale name and
  // undo. Keyed on the file name changing, not on it being set: the X's own
  // render still shows the old file until the caller's clear lands. State
  // adjusted during render, React's pattern for resetting on a prop change.
  const identity = props.previewUrl ?? props.fileName;
  const [shown, setShown] = useState(identity);
  const [reported, setReported] = useState(props.importStatus?.id);
  if (shown !== identity || reported !== props.importStatus?.id) {
    setShown(identity);
    setReported(props.importStatus?.id);
    setRejection(null);
    if (props.fileName || props.importStatus) setCleared(null);
  }
  /** Set by the X when it offers an Undo: the X unmounts with the file, so
   *  focus moves to the Undo once it mounts instead of falling to <body>. */
  const focusUndo = useRef(false);
  const browseRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const rejected = rejection && rejection.shown === props.fileName;
  const description = `${id}-file${props.importStatus ? ` ${id}-import` : ""}${rejected ? ` ${id}-error` : ""}`;
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    accept: props.accept,
    multiple: false,
    noClick: true,
    noKeyboard: true,
    onDrop: (files, rejected) => {
      if (rejected.length) {
        setRejection({
          shown: props.fileName,
          text: rejected.some((f) => f.errors.some((e) => e.code === "too-many-files"))
            ? t("Drop one file.")
            : t("Choose {{types}} for {{label}}.", {
              types: new Intl.ListFormat(getLanguage(), { type: "disjunction" }).format(Object.values(props.accept).flat()),
              label: props.label,
            }),
        });
        return;
      }
      setRejection(null);
      if (files[0]) props.onFile(files[0]);
    },
  });
  return (
    <div className="min-w-0 flex-1">
      <div
        {...getRootProps({
          // AssetDropOverlay's window listener yields to marked field targets,
          // so a PNG aimed here is not diverted into its window-wide chooser.
          [FILE_DROP_ATTR]: "",
          className: cn(
            "flex items-center gap-2 rounded-lg border bg-field p-2 transition-colors focus-within:border-ring",
            !props.fileName && "border-dashed",
            rejected && "border-destructive bg-destructive-soft",
            isDragActive && "border-primary bg-primary-soft",
          ),
        })}
      >
        {props.previewUrl ? (
          <img
            src={props.previewUrl}
            alt=""
            className="size-9 shrink-0 rounded-sm object-cover"
            style={{ background: CHECKER }}
          />
        ) : (
          <div className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <ImagePlus aria-hidden="true" className="size-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="break-words text-xs font-medium">{props.label}</div>
          <div id={`${id}-file`} title={props.fileName} className="break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {props.fileName ?? t("Drop or browse")}
          </div>
          {props.fileName && <div className="text-xs text-muted-foreground">
            {props.pixels
              ? t("{{width}} × {{height}} px", { width: props.pixels.w, height: props.pixels.h })
              : props.vector && t("Vector artwork")}
          </div>}
        </div>
        <Button
          ref={browseRef}
          id={props.browseId}
          data-file-drop-browse
          type="button"
          variant="outline"
          size="xs"
          aria-label={t("Browse {{label}}", { label: props.label })}
          aria-describedby={description}
          onClick={open}
          className="ml-auto shrink-0 touch:min-h-11 touch:min-w-11"
        >
          {t("Browse")}
        </Button>
        {props.fileName && props.onClear && (
          <Button
            type="button" variant="ghost" size="icon"
            aria-label={t("Remove {{label}}", { label: props.label })}
            title={t("Remove")}
            onClick={() => {
              const undo = props.onClear?.() ?? undefined;
              setCleared({ name: props.fileName!, undo });
              // The X goes with the file: keep keyboard focus on Browse.
              if (undo) focusUndo.current = true;
              else browseRef.current?.focus();
            }}
            className="size-5 shrink-0 text-muted-foreground hover:text-foreground touch:min-h-11 touch:min-w-11"
          >
            <X className="size-3.5" />
          </Button>
        )}
        <input {...getInputProps({
          "aria-label": t("Choose {{label}} file", { label: props.label }),
          "aria-describedby": description,
          "aria-invalid": rejected || undefined,
        })} />
      </div>
      {/* Always mounted: a live region announces text added to it, not one
          inserted with its text. */}
      <div role="status" aria-atomic="true">
        {props.importStatus && <div id={`${id}-import`} className="mt-1">
          <ArtworkImportFeedback state={props.importStatus} showResolution={false} />
        </div>}
        {cleared && !props.fileName && (
          <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {t("Removed {{name}}.", { name: cleared.name })}{" "}
            {cleared.undo ? (
              <Button type="button" size="xs" variant="link" className="h-auto p-0 text-xs"
                ref={(el) => { if (el && focusUndo.current) { focusUndo.current = false; el.focus(); } }}
                onClick={() => {
                  // This button goes with the note: hand focus back to Browse.
                  browseRef.current?.focus();
                  setCleared(null); cleared.undo!();
                }}>
                {t("Undo")}
              </Button>
            ) : t("{{shortcut}} brings it back.", { shortcut: shortcutLabel("⌘Z") })}
          </p>
        )}
      </div>
      {rejected && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-destructive-text [overflow-wrap:anywhere]">{rejection.text}</p>
      )}
    </div>
  );
}
