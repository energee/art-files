import { useEffect, useMemo, useRef, useState } from "react";
import { assetToFile, previewOnce, readCustomImage, readPrintMask, readPacked, readRaster,
  type AssetReadPhase, type CustomFile, type LoadedRaster } from "@/assets/io";
import { importedFontBundle } from "@/fonts";
import { useCachedT } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { ArtworkOrigins, packArtwork, type EditorArtwork } from "@/masterArtwork";
import { mintCustomAssetId } from "@/model/clipboard";
import { heldAssetIds, referencedAssetIds, referencedFontIds, type Doc } from "@/model/edit";
import type { MasterAssets } from "@/model/files";
import type { ImageLayer } from "@/model/layers";
import type { useDocumentEdits } from "@/useDocumentEdits";
import type { useMasterSession } from "@/useMasterSession";
import { useOwnedToast } from "@/useOwnedToast";
import { useStableCallback } from "@/useStableCallback";

export type ArtworkImport = {
  id: number;
  name: string;
  label: string;
  phase: AssetReadPhase | "ready" | "error";
  previousName?: string;
  pixels?: { w: number; h: number };
  vector?: boolean;
  error?: string;
};

/** Disabled variants and label-only layers still own usable image wells. */
function hasImageLayer(doc: Doc, id: string) {
  return doc.master.layers.some(layer => layer.id === id && layer.kind === "image")
    || doc.master.variants.some(variant => variant.layers[id]?.kind === "image")
    || doc.label.overrides?.[id]?.kind === "image";
}

type SetSlot = (fn: (old: LoadedRaster | null) => LoadedRaster | null) => void;
type Inputs = {
  active: boolean;
  edits: Pick<ReturnType<typeof useDocumentEdits>,
    "doc" | "past" | "future" | "jump" | "markDirty" | "setContent">;
  session: Pick<ReturnType<typeof useMasterSession>, "origins" | "adopting" | "setAdopting" | "isAdopting" | "crossSwitch">;
  clearSelection: () => void;
};

/** Open decodes before replacing the document. A decoder never mints a URL:
 * only an accepted commit may acquire previews owned by this tab. */
async function decodeArtwork(assets: MasterAssets) {
  const [texture, mask, images] = await Promise.all([
    assets.texture && readPacked(assets.texture, readRaster),
    assets.mask && readPacked(assets.mask, readRaster),
    Promise.all(Object.entries(assets.customImages ?? {}).map(async ([id, asset]) =>
      [id, await readPacked(asset, readCustomImage)] as const)),
  ]);
  return { texture, mask, images };
}

/** Owns the editor's decoded artwork, previews and document/run guards, including
 * history boundaries, late drops, master adoption and deliberate tab closure. */
export function useDocumentArtwork({ active, edits, session, clearSelection }: Inputs) {
  const t = useCachedT();
  const { doc, past, future, jump: jumpDoc, markDirty, setContent } = edits;
  const { master, label } = doc;
  const { origins, adopting } = session;
  const [texture, setTexture] = useState<LoadedRaster | null>(null);
  const [mask, setMask] = useState<LoadedRaster | null>(null);
  // Every per-id image asset this document carries: image layers' art,
  // collab logos included (an image layer's value is a key here).
  const [customImages, setCustomImages] = useState<Record<string, CustomFile>>({});
  const [importFeedback, setImportFeedback] = useState<Record<string, ArtworkImport>>({});
  const feedbackRun = useRef(0);
  const importRun = useRef(0);
  const imageRuns = useRef(new Map<string, number>());
  const latestDoc = useRef(doc);
  latestDoc.current = doc;
  // Progress belongs to the current view. Load errors belong to the artwork:
  // switching masters can leave both failed label slots exactly as they were.
  function clearImportFeedback() {
    feedbackRun.current++;
    setImportFeedback({});
  }
  function dismissImport(key: string) {
    setImportFeedback(old => {
      const next = { ...old };
      delete next[key];
      return next;
    });
  }

  /** Phase changes come from the actual reader, never a timer or guessed %. */
  async function importFile<T extends { pixels?: { w: number; h: number }; image?: { kind: string } }>(
    key: string, file: File, label: string, previousName: string | undefined,
    current: () => boolean,
    read: (file: File, report: (phase: AssetReadPhase) => void) => Promise<T>,
    commit: (decoded: T) => void, error: { clear: () => void; set: (message: string) => void },
  ) {
    const feedback = feedbackRun.current;
    const id = ++importRun.current;
    const update = (phase: ArtworkImport["phase"], detail: Partial<ArtworkImport> = {}) => {
      if (!alive.current || !current() || feedback !== feedbackRun.current) return;
      setImportFeedback(old => {
        const next = { ...old };
        delete next[key];
        next[key] = { id, name: file.name, label, previousName, phase, ...detail };
        return next;
      });
    };
    error.clear();
    update("reading");
    try {
      const decoded = await read(file, phase => update(phase));
      if (!alive.current || !current()) return;
      commit(decoded);
      error.clear();
      update("ready", { pixels: decoded.pixels, vector: decoded.image?.kind === "svg" });
    } catch (err) {
      if (!alive.current || !current()) return;
      let template = 'Could not load image "{{name}}": {{error}}';
      if (key === "texture") template = 'Could not load texture "{{name}}": {{error}}';
      if (key === "mask") template = 'Could not load mask "{{name}}": {{error}}';
      const message = t(template, { name: file.name, error: errMsg(err) });
      update("error", { error: message });
      error.set(message);
    }
  }
  /** False once this tab has unmounted (set by the unmount cleanup that
   *  releases `held`): every asset commit checks it (#432). */
  const alive = useRef(true);
  const savedAssetsRef = useRef({ texture, mask, customImages });
  savedAssetsRef.current = { texture, mask, customImages };
  function installArtwork(next: EditorArtwork) {
    clearImportFeedback();
    const old = savedAssetsRef.current;
    if (next.texture !== old.texture) {
      textureError.clear();
      if (old.texture) URL.revokeObjectURL(old.texture.previewUrl);
    }
    if (next.mask !== old.mask) {
      maskError.clear();
      if (old.mask) URL.revokeObjectURL(old.mask.previewUrl);
    }
    for (const [id, file] of Object.entries(old.customImages))
      if (next.customImages[id] !== file) URL.revokeObjectURL(file.previewUrl);
    savedAssetsRef.current = next;
    setTexture(next.texture);
    setMask(next.mask);
    setCustomImages(next.customImages);
  }

  function moveHistory(index: number) {
    const current = past.length;
    if (!Number.isInteger(index) || index < 0 || index > current + future.length || index === current) return;
    clearImportFeedback();
    const forward = index > current;
    // A jump crosses exactly the same boundaries as repeated Undo or Redo.
    // Install each crossing so intermediate thumbnail URLs are also released,
    // but only resume adoption for the final destination.
    let crossed = false;
    for (let cursor = current; cursor !== index; cursor += forward ? 1 : -1) {
      let boundary = doc;
      if (forward) boundary = future[cursor - current];
      else if (cursor < current) boundary = past[cursor];
      const restored = session.crossSwitch(boundary, forward, savedAssetsRef.current);
      if (!restored) continue;
      runs.current.adopt++;
      installArtwork(restored);
      crossed = true;
    }
    if (crossed) {
      if (adopting.current) void adoptMasterAssets(adopting.current, savedAssetsRef.current);
      clearSelection();
    }
    jumpDoc(index);
  }
  const jump = useStableCallback(moveHistory);
  const undo = useStableCallback(() => moveHistory(past.length - 1));
  const redo = useStableCallback(() => moveHistory(past.length + 1));
  /** Replaces (or, with null, removes) a loaded asset, revoking the old
   *  thumbnail URL — the one shape every drop and every X share. `next` is a
   *  previewOnce minter, called in the updater, so the new thumbnail URL is
   *  minted only as the value commits (#432); a closed tab commits nothing. */
  const swapLoaded = <T extends { previewUrl: string }>(
    set: (fn: (old: T | null) => T | null) => void, next: (() => T) | null,
  ) => {
    if (!alive.current) return;
    markDirty();
    set((old) => { if (old) URL.revokeObjectURL(old.previewUrl); return next?.() ?? null; });
  };

  /** The texture/mask well's X. Those slots are outside the history (see
   *  history.ts), so ⌘Z can't bring a cleared file back; this always returns
   *  the well's Undo instead (#426). It restores the value the clear actually
   *  removed (read in the updater, not a render's closure, so a decode landing
   *  in between can't swap in an older file), keeping its bytes and minting a
   *  fresh thumbnail URL, since the clear revoked the old one. A drop still
   *  decoding for the slot is dropped with it (#686). */
  const clearLoaded = (slot: "texture" | "mask", set: SetSlot) => {
    runs.current[slot]++;
    dismissImport(slot);
    (slot === "texture" ? textureError : maskError).clear();
    let gone: LoadedRaster | null = null;
    swapLoaded<LoadedRaster>((fn) => set((old) => { gone = old; return fn(old); }), null);
    return () => {
      const was: LoadedRaster | null = gone;
      if (was) swapLoaded(set, previewOnce(was, assetToFile({ name: was.name, bytes: was.srcBytes })));
    };
  };

  /** A successful decode clears only its own slot's earlier failure — not the
   *  other slot's error, which it may land beside (adoptMasterAssets decodes
   *  both at once). */
  const textureError = useOwnedToast(active);
  const maskError = useOwnedToast(active);
  /** Bumped when an open installs another document. A tab stays pristine while
   *  its first drop decodes, so an open can reuse it; a decode started before
   *  that belongs to the replaced document and must not commit (#685). Boot
   *  restore doesn't bump it: that is the same untitled document, so art
   *  dropped during it still lands. */
  const docRun = useRef(0);
  const sameDocument = () => {
    const run = docRun.current;
    return () => run === docRun.current;
  };
  // Picking a file starts an asynchronous decode. Until it commits, the last
  // render still holds the old artwork. Texture and mask can load concurrently.
  const [imports, setImports] = useState(0);
  function trackImport(read: Promise<void>) {
    const current = sameDocument();
    setImports(count => count + 1);
    return read.finally(() => {
      if (current() && alive.current) setImports(count => count - 1);
    });
  }
  /** Bumped by every drop on a slot and by its X (`texture`, `mask`), and by
   *  every master's adopt (`adopt`). */
  const runs = useRef({ texture: 0, mask: 0, adopt: 0 });
  /** sameDocument that also takes the newest run of `kind`: of two drops on a
   *  slot, or two masters' adopts, only the newer commits, whichever decode
   *  finishes last (#686, #687). */
  const newestRun = (kind: "texture" | "mask" | "adopt") => {
    const run = ++runs.current[kind];
    const sameDoc = sameDocument();
    return () => alive.current && sameDoc() && run === runs.current[kind];
  };
  /** swapLoaded's `set` for a master's template art: only a slot still empty
   *  when the decode lands takes it (#687). */
  const fillEmpty = (set: SetSlot): SetSlot => (fn) => set((old) => {
    if (old) return old;
    const next = fn(null);
    return next && origins.current.template(next);
  });
  async function adoptRaster(slot: "texture" | "mask", file: File, current: () => boolean) {
    const error = slot === "texture" ? textureError : maskError;
    try {
      const decoded = await readRaster(file);
      if (!current()) return;
      swapLoaded(fillEmpty(slot === "texture" ? setTexture : setMask), previewOnce(decoded, file));
      error.clear();
    } catch (err) {
      if (!current()) return;
      const details = { name: file.name, error: errMsg(err) };
      error.set(slot === "texture"
        ? t('Could not load texture "{{name}}": {{error}}', details)
        : t('Could not load mask "{{name}}": {{error}}', details));
    }
  }

  /** An image layer's well: read the dropped file into the per-id store
   *  and point the layer (its fill value, or the master's own asset) at the
   *  minted id. The previous asset's bytes are deliberately KEPT: undo can
   *  point the layer back at it (#75), until no history step can (#737). */
  // A good image clears only the load error a bad one set (#511).
  const imageError = useOwnedToast(active);
  const feedbackMaster = useRef(master.id);
  useEffect(() => {
    if (feedbackMaster.current !== master.id) {
      feedbackMaster.current = master.id;
      clearImportFeedback();
      imageError.clear();
      return;
    }
    const removed = Object.keys(importFeedback).filter(key => key.startsWith("layer:")
      && !hasImageLayer(doc, key.slice("layer:".length)));
    if (!removed.length) return;
    for (const key of removed) {
      const id = key.slice("layer:".length);
      imageRuns.current.set(id, (imageRuns.current.get(id) ?? 0) + 1);
    }
    setImportFeedback(old => Object.fromEntries(Object.entries(old).filter(([key]) => !removed.includes(key))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only document changes can remove a layer
  }, [master, label.overrides]);
  function readLayerImage(layer: ImageLayer, f: File) {
    const run = (imageRuns.current.get(layer.id) ?? 0) + 1;
    imageRuns.current.set(layer.id, run);
    const sameDoc = sameDocument();
    const masterId = master.id;
    const current = () => sameDoc() && imageRuns.current.get(layer.id) === run
      && latestDoc.current.master.id === masterId
      && hasImageLayer(latestDoc.current, layer.id);
    const previous = customImages[layer.asset];
    return importFile(`layer:${layer.id}`, f, layer.name, previous?.sourceName ?? previous?.name,
      current, layer.role === "printMask" ? readPrintMask : readCustomImage, decoded => {
        const assetId = mintCustomAssetId();
        const mint = previewOnce(decoded, f);
        setCustomImages((old) => ({ ...old, [assetId]: mint() }));
        // A decode is its own undo step, not part of the last typing burst.
        setContent(layer, assetId, false);
      }, imageError);
  }

  function clearLayerImage(layer: ImageLayer) {
    imageRuns.current.set(layer.id, (imageRuns.current.get(layer.id) ?? 0) + 1);
    dismissImport(`layer:${layer.id}`);
    imageError.clear();
    setContent(layer, "", false);
  }

  // Replaced art stays only while undo, redo or the bench can reach it: once
  // the stack trims it, or a new edit ends its redo, nothing can (#737). Runs
  // per undo step, not per keystroke: folded edits keep `past` and an empty
  // `future`. `gone` comes from this render's store, so art added since, whose
  // doc this render hasn't seen, is never in it. A history with no past has
  // replaced nothing yet, so an open leaves everything it unpacked.
  const imageIds = useMemo(() => Object.keys(customImages), [customImages]);
  useEffect(() => {
    if (!past.length || !imageIds.length) return;
    // Usually everything is still live. Only walk history as far as the
    // last outstanding asset, starting from the most recent replacement.
    const gone = new Set(imageIds);
    const protect = (entry: typeof doc) => {
      for (const id of heldAssetIds(entry.master, entry.label)) gone.delete(id);
    };
    protect(doc);
    for (let i = past.length - 1; i >= 0 && gone.size; i--) protect(past[i]);
    for (let i = 0; i < future.length && gone.size; i++) protect(future[i]);
    if (!gone.size) return;
    for (const id of gone) URL.revokeObjectURL(customImages[id].previewUrl);
    setCustomImages((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !gone.has(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above; use this step's document and asset store
  }, [past, future.length]);

  /** Preview and exports never decode replaced art kept for undo (#75).
   * Save also includes any artwork the label has set aside on the bench.
   * Keyed by the live-id list, so an edit that changes no image
   *  reference keeps the same object and the preview doesn't re-decode. */
  const liveIds = useMemo(() => {
    if (!imageIds.length) return "";
    const refs = referencedAssetIds(master, label);
    return imageIds.filter((id) => refs.has(id)).join("\n");
  }, [imageIds, master, label]);
  const liveImages = useMemo(() => Object.fromEntries(
    liveIds ? liveIds.split("\n").map((id) => [id, customImages[id]]) : []), [customImages, liveIds]);
  /** Adopt a master's template assets under the label-delta rule: art the
   *  label already loaded wins — only EMPTY slots fall back to the master's,
   *  and image bytes fill in only for ids the store doesn't hold (checked
   *  again as they commit, so an id filled meanwhile mints no thumbnail).
   *  Slots are read from savedAssetsRef, not this render's state: a switch
   *  adopts only after its awaits (the library write), so art dropped in
   *  that window must still win (#516). Texture and mask are checked again
   *  as they commit too. A newer adopt or open drops every pending asset:
   *  another master or label can name the same image id with different art. */
  async function adoptMasterAssets(a: MasterAssets, slots = savedAssetsRef.current): Promise<void> {
    const { texture, mask, customImages } = slots;
    const current = newestRun("adopt");
    session.setAdopting(a);
    // A failed layer image must not unlock a save while either plate is
    // still decoding. A superseded master never unlocks its successor.
    const results = await Promise.allSettled([
      !texture && a.texture ? adoptRaster("texture", assetToFile(a.texture), current) : null,
      !mask && a.mask ? adoptRaster("mask", assetToFile(a.mask), current) : null,
      (async () => {
        const missing = Object.entries(a.customImages ?? {}).filter(([id]) => !customImages[id]);
        if (!missing.length) return;
        const entries = await Promise.all(missing.map(async ([id, x]) =>
          [id, await readPacked(x, readCustomImage)] as const));
        if (!alive.current || !current()) return;
        setCustomImages((prev) => {
          if (!current()) return prev;
          return {
            ...Object.fromEntries(entries.filter(([id]) => !prev[id]).map(([id, mint]) => [id, origins.current.template(mint())])), ...prev,
          };
        });
      })(),
    ]);
    if (!current()) return;
    session.setAdopting(null);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  /** The assets this tab holds right now, read by the unmount cleanup: a
   *  closed tab releases their thumbnails, or each one pins its file's bytes
   *  for the rest of the session (#85).
   *  `alive` goes false with it, so a decode that lands after the tab closed
   *  commits nothing: React 19 still runs a setState updater on an unmounted
   *  component, and the updater is where the thumbnail is minted (#432). */
  const held = useRef({ texture, mask, customImages });
  held.current = { texture, mask, customImages };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const { texture, mask, customImages } = held.current;
      for (const a of [texture, mask, ...Object.values(customImages)]) if (a) URL.revokeObjectURL(a.previewUrl);
    };
  }, []);


  function resetArtwork(localFonts?: MasterAssets["fonts"]) {
    origins.current = new ArtworkOrigins(localFonts);
    swapLoaded(setTexture, null);
    swapLoaded(setMask, null);
    setCustomImages((old) => {
      for (const file of Object.values(old)) URL.revokeObjectURL(file.previewUrl);
      return {};
    });
  }

  function installDecodedArtwork(decoded: Awaited<ReturnType<typeof decodeArtwork>>, local: MasterAssets,
    legacyImages: NonNullable<MasterAssets["customImages"]>) {
    const origin = origins.current;
    if (decoded.texture) {
      const mint = decoded.texture;
      swapLoaded(setTexture, local.texture ? mint : () => origin.template(mint()));
    }
    if (decoded.mask) {
      const mint = decoded.mask;
      swapLoaded(setMask, local.mask ? mint : () => origin.template(mint()));
    }
    if (decoded.images.length) setCustomImages(() => Object.fromEntries(decoded.images.map(([id, mint]) =>
      [id, local.customImages?.[id] || legacyImages[id] ? mint() : origin.template(mint())])));
  }

  function addImages(images: [string, () => CustomFile][]) {
    if (images.length) setCustomImages(old => ({
      ...old, ...Object.fromEntries(images.map(([id, mint]) => [id, mint()])),
    }));
  }

  function labelAssets() {
    const local = origins.current.local(savedAssetsRef.current);
    return packArtwork(local, origins.current.fonts, heldAssetIds(master, label));
  }

  function onPacked() {
    origins.current = new ArtworkOrigins(importedFontBundle(referencedFontIds(master, label)));
  }

  function currentDocument() {
    const current = sameDocument();
    return () => alive.current && current();
  }

  return {
    texture, mask, customImages, liveImages, savedAssetsRef, alive,
    installArtwork, adoptMasterAssets, undo, redo, jump,
    cancelAdopt: () => { runs.current.adopt++; clearImportFeedback(); },
    invalidateDocument: () => {
      docRun.current++;
      setImports(0);
      clearImportFeedback();
      textureError.clear();
      maskError.clear();
      imageError.clear();
    },
    currentDocument, addImages, resetArtwork, decodeArtwork, installDecodedArtwork,
    labelAssets, onPacked, importing: imports > 0 || session.isAdopting,
    importFeedback, feedbackVersion: feedbackRun.current, dismissImport, clearLayerImage,
    onTexture: (file: File) => trackImport(importFile("texture", file, t("Texture"), texture?.name,
      newestRun("texture"), readRaster, decoded => swapLoaded(setTexture, previewOnce(decoded, file)), textureError)),
    onMask: (file: File) => trackImport(importFile("mask", file, t("Metallic mask"), mask?.name,
      newestRun("mask"), readRaster, decoded => swapLoaded(setMask, previewOnce(decoded, file)), maskError)),
    onLayerImage: (layer: ImageLayer, file: File) => trackImport(readLayerImage(layer, file)),
    clearTexture: () => clearLoaded("texture", setTexture),
    clearMask: () => clearLoaded("mask", setMask),
  };
}
