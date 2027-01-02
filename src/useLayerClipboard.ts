// The OS clipboard is shared across tabs, windows and app launches. The
// model validates the payload; this boundary owns focus and asset lifetimes.
import { useEffect } from "react";
import { imageBundle, readCustomImage, readPacked, readPrintMask, type CustomFile } from "@/assets/io";
import type { FontFamilyId } from "@/fontCatalog";
import { importedFontBundle, registerImportedFonts } from "@/fonts";
import { t } from "@/i18n";
import { dialogOpen, keyOwner } from "@/keys";
import { BLEED_SHIFT } from "@/layout";
import {
  ClipboardError, clipboardAssets, clipboardFontIds, copyLayers, readClipboard, rekeyClipboardImages,
  writeClipboard, type LayerClipboard,
} from "@/model/clipboard";
import { isPage } from "@/model/multiEdit";
import type { Box } from "@/model/place";
import type { LayerRow } from "@/model/rows";
import { notify } from "@/notify";
import { useStableCallback } from "@/useStableCallback";

const MIME = "application/x-label-lab-layers";

type Options = {
  active: boolean;
  editing: boolean;
  selected: readonly string[];
  rows: LayerRow[];
  rowById: ReadonlyMap<string, LayerRow>;
  rowBoxes: () => ReadonlyMap<string, Box> | undefined;
  family: FontFamilyId;
  images: Record<string, CustomFile>;
  sameDocument: () => () => boolean;
  remove: () => void;
  commit: (clip: LayerClipboard, images: [string, () => CustomFile][]) => void;
  waitForBoxes: () => void;
  toastId: string;
};

export function useLayerClipboard(opts: Options) {
  const canCopy = opts.active && !opts.editing && opts.selected.length > 0 && opts.selected.every(id => {
    const row = opts.rowById.get(id);
    return row && !isPage(row.layer);
  });
  const toast = { id: opts.toastId };
  const serialize = () => {
    const content = copyLayers(opts.rows.map(row => row.layer), opts.selected, opts.rowBoxes() ?? new Map(),
      { bleed: BLEED_SHIFT, fontFamily: opts.family });
    const assets = new Set<string>();
    for (const l of content.layers) if (l.kind === "image" && l.asset) assets.add(l.asset);
    return writeClipboard(clipboardAssets(content, imageBundle(opts.images, assets) ?? {},
      importedFontBundle(clipboardFontIds(content))));
  };
  const copyFailed = (error: unknown) => {
    if (error instanceof ClipboardError) {
      if (error.code === "missing-box") return opts.waitForBoxes();
      if (error.code === "missing-image" || error.code === "missing-font")
        return notify.error(t("A selected layer is missing its image or font."), toast);
      if (error.code === "too-large") return notify.error(t("Selection too large. Copy fewer layers."), toast);
    }
    notify.error(t("Could not copy layers. Check clipboard access and try again."), toast);
  };
  const copy = async () => {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(serialize());
      notify.success(t("Layers copied"), toast);
    } catch (error) { copyFailed(error); }
  };

  // Use the latest edit closure when decoding finishes, not the document
  // from the initial event. A tab switch must never redirect a pending paste.
  const commit = useStableCallback(opts.commit);
  const paste = async (event?: ClipboardEvent) => {
    const current = opts.sameDocument();
    try {
      const data = event?.clipboardData;
      const clip = readClipboard(data ? data.getData(MIME) || data.getData("text/plain") : await navigator.clipboard.readText());
      if (!current()) return;
      if (!clip) {
        if (!event) notify.info(t("Copy layers in Captiva before pasting."), toast);
        return;
      }
      event?.preventDefault();
      const incoming = rekeyClipboardImages(clip, Object.keys(opts.images));
      const masks = new Set<string>();
      for (const l of incoming.clip.layers) if (l.kind === "image" && l.role === "printMask") masks.add(l.asset);
      const images = await Promise.all(Object.entries(incoming.images).map(async ([id, asset]): Promise<[string, () => CustomFile]> =>
        [id, await readPacked(asset, masks.has(id) ? readPrintMask : readCustomImage)]));
      if (!current()) return;
      if (clip.fonts) await registerImportedFonts(clip.fonts);
      if (current()) commit(incoming.clip, images);
    } catch {
      if (current()) notify.error(t("Could not paste layers. Check clipboard access or copy the layers again."), toast);
    }
  };

  const ownsEvent = (event: Event) => {
    if (event.defaultPrevented || !opts.active || opts.editing || dialogOpen()) return false;
    const owner = keyOwner(event.target);
    const target = event.target as Element | null;
    if (owner === "text" || owner === "popup" || target?.closest?.("[data-sonner-toaster]")) return false;
    if (event.type === "paste") return true;
    if (!canCopy) return false;
    // WebKit leaves focus on the document tab even after clicking a layer
    // in the new document. The tab owns arrow keys, not clipboard commands.
    if (!target?.closest?.('[role="tab"]') &&
      (owner === "widget" || target?.closest?.("button:not([data-slot=sidebar-menu-button])"))) return false;
    const selection = document.getSelection();
    return !selection?.rangeCount || selection.isCollapsed;
  };
  // WebKit asks whether Edit → Cut is available before dispatching cut.
  // A layer selection isn't editable DOM, so claim it without writing yet.
  const beforeCut = useStableCallback((event: Event) => {
    if (ownsEvent(event)) event.preventDefault();
  });
  const onClipboard = useStableCallback((event: ClipboardEvent) => {
    const data = event.clipboardData;
    if (!data || !ownsEvent(event)) return;
    if (event.type === "paste") {
      void paste(event);
      return;
    }
    try {
      const payload = serialize();
      // WebKit can strip custom types on cross-window transfers. Plain
      // text is independently sufficient and must succeed before a cut.
      data.setData("text/plain", payload);
      data.setData(MIME, payload);
      if (!data.types.includes("text/plain")) return copyFailed(new Error("Clipboard write refused"));
      event.preventDefault();
      if (event.type === "cut") opts.remove();
    } catch (error) { copyFailed(error); }
  });
  useEffect(() => {
    if (!opts.active) return;
    document.addEventListener("beforecut", beforeCut);
    document.addEventListener("copy", onClipboard);
    document.addEventListener("cut", onClipboard);
    document.addEventListener("paste", onClipboard);
    return () => {
      document.removeEventListener("beforecut", beforeCut);
      document.removeEventListener("copy", onClipboard);
      document.removeEventListener("cut", onClipboard);
      document.removeEventListener("paste", onClipboard);
    };
  }, [opts.active, beforeCut, onClipboard]);
  return { canCopy, copy, paste };
}
