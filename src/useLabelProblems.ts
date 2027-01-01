// useLabelProblems.ts — what is wrong with the label, and the toasts that say
// so: an invalid value or an unprintable character, which block the export, the
// renderers' error, and the resolver's warnings.
import { useEffect, useRef, useState } from "react";
import { useCachedT } from "@/i18n";
import type { EditorPanels } from "@/useEditorPanels";
import type { LayerSelection } from "@/useLayerSelection";
import { useOwnedToast } from "@/useOwnedToast";

export function useLabelProblems({ active, layerSelection, setSidebarOpen }: {
  active: boolean;
  layerSelection: LayerSelection;
  setSidebarOpen: EditorPanels["setSidebarOpen"];
}) {
  const t = useCachedT();
  const { rows, rowById, errors, resolveWarnings, setSelection, editContent } = layerSelection;
  // The header carries no messages; everything reported here is a toast
  // (notify.ts). One that stays true until fixed belongs to the source that
  // raised it (useOwnedToast): its clear() dismisses only its own, so one
  // source's success never wipes another's error (#473, #511), and it shows
  // only while this tab is in front. renderError is the renderers' message
  // (every good frame clears it).
  const [renderError, setRenderError] = useState("");
  // Invalid filled values (such as a bad UPC) block exports. An export command
  // on a blocked label builds nothing and shows the "Can't export yet" toast
  // (guardExport), whose Show layer selects the first of them and focuses its
  // value field; the Layers list marks each with a dot.
  const errorList = Object.entries(errors).map(([id, e]) => `${rowById.get(id)?.layer.name ?? id}: ${e}`);
  const blocked = errorList.length > 0;
  const selectInvalidLayer = (id = Object.keys(errors)[0]) => {
    if (!id) return;
    setSelection({ ids: [id], anchor: id });
    editContent(id);
  };
  // Read by the toast's action, which outlives the render that showed it: the
  // first invalid layer may have changed by the time it is clicked.
  const selectInvalidRef = useRef(selectInvalidLayer);
  selectInvalidRef.current = selectInvalidLayer;
  const blockedWhy = errorList.join(" · ");
  // The blocked label's toast: owned by this tab, shown only while it is in
  // front, and gone once the label stops being blocked. A repeat attempt
  // replaces it rather than stacking another. The screen-reader status region
  // in the header announces the label becoming blocked.
  const blockedToast = useOwnedToast(active);
  // A glyph error comes from measuring these rows, not the resolver. Drop
  // its Show layer action on the next edit, even if a code is now invalid.
  const glyphBlock = useRef(false);
  useEffect(() => {
    if (glyphBlock.current) {
      glyphBlock.current = false;
      blockedToast.clear();
    }
  }, [rows, blockedToast]);
  useEffect(() => { if (!blocked) blockedToast.clear(); }, [blocked, blockedToast]);
  // The renderers' message and the resolver's warnings (a label overriding a
  // layer the master lacks, an unknown variant, a reference to a missing layer)
  // each own a toast of this tab. It is set when the text appears or changes and
  // cleared when the text goes; a toast the user closed stays closed until then.
  const renderErrorToast = useOwnedToast(active);
  useEffect(() => {
    if (renderError) renderErrorToast.set(renderError); else renderErrorToast.clear();
  }, [renderError, renderErrorToast]);
  const warningToast = useOwnedToast(active);
  const warningText = resolveWarnings.join(" · ");
  useEffect(() => {
    if (warningText) warningToast.set(warningText, "warning"); else warningToast.clear();
  }, [warningText, warningToast]);
  function showExportBlock(description: string, layerId?: string) {
    glyphBlock.current = layerId !== undefined;
    blockedToast.set(t("Can't export yet"), "error", {
      description,
      action: { label: t("Show layer"), onClick: () => { setSidebarOpen(true); selectInvalidRef.current(layerId); } },
    });
  }
  const guardExport = (run: () => void) => () => {
    if (blocked) showExportBlock(blockedWhy);
    else run();
  };
  /** An export met a character the font can't print. */
  const onMissingGlyph = (id: string, characters: string) => {
    const reason = t("This font cannot print {{characters}}. Replace them or choose another font.", { characters });
    showExportBlock(`${rowById.get(id)?.layer.name ?? id}: ${reason}`, id);
  };
  return { renderError, setRenderError, blocked, blockedWhy, guardExport, onMissingGlyph };
}
export type LabelProblems = ReturnType<typeof useLabelProblems>;
