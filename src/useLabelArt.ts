// useLabelArt.ts — the art one editor tab holds: the texture, the mask and the
// per-id image store (every image layer's file). Every change to it happens
// here: a drop, a well's X, a master's template art, an opened label's art, and
// the release of thumbnail URLs when art is replaced or the tab closes. Other
// files ask for a change by what it means (clearTexture, installArt); no setter, run
// counter or load-error toast leaves this file. Also derived here: the layers
// that draw, the images the document still names, and the asset inputs the
// preview and the exports plan and build from. Decoding a file is assets/io.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  assetToFile, mintCustomAssetId, previewOnce, readCustomImage, readPacked, readPrintMask, readRaster,
  type CustomFile, type LoadedRaster,
} from "@/assets/io";
import type { Coalesce } from "@/history";
import { t } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { heldAssetIds, referencedAssetIds, type Doc } from "@/model/edit";
import type { MasterAssets } from "@/model/files";
import { PAGE_ART_ID, type ImageLayer, type Layer, type LayerValue } from "@/model/layers";
import { rowDraws, type LayerRow } from "@/model/rows";
import type { PlanAssets } from "@/plan";
import { useOwnedToast } from "@/useOwnedToast";

/** A texture or mask slot's state setter, or fillEmpty's wrapper of one. */
type SetSlot = (fn: (old: LoadedRaster | null) => LoadedRaster | null) => void;

/** The page-art layers bound to the loaded slots: a background/mask layer
 *  draws the slot's art (under PAGE_ART_ID) while the slot holds any, and
 *  nothing otherwise — a layer the master switched off is not in `layers`
 *  at all, so switching Background off is what the old eye did. The slots
 *  are fixed roles in both containers (labelfile.ts's texture/<name>,
 *  mask/<name>), so the layers carry no id of their own. */
function withPageArt(layers: Layer[], hasTexture: boolean, hasMask: boolean): Layer[] {
  return layers.map((l) => {
    if (l.kind !== "image" || (l.role !== "background" && l.role !== "mask")) return l;
    const has = l.role === "background" ? hasTexture : hasMask;
    return { ...l, asset: has ? PAGE_ART_ID[l.role] : "" };
  });
}

export function useLabelArt({
  active, rows, doc, past, future, guides, markDirty, setContent,
}: {
  active: boolean;
  rows: readonly LayerRow[];
  doc: Doc;
  /** The undo and redo stacks: art any of their entries names is kept. */
  past: readonly Doc[];
  future: readonly Doc[];
  /** Handed to the planner with the assets (planAssetsOf). */
  guides: PlanAssets["guides"];
  /** Marks the document unsaved. The texture and mask are outside the undo
   *  history, so changing one is not an edit, which would do it. */
  markDirty: () => void;
  /** The edit that points a layer at a dropped image's id. */
  setContent: (layer: Layer, value: LayerValue, coalesce?: Coalesce) => void;
}) {
  const { master, label } = doc;
  const [texture, setTexture] = useState<LoadedRaster | null>(null);
  const [mask, setMask] = useState<LoadedRaster | null>(null);
  // Every per-id image asset this document carries: image layers' art,
  // collab logos included (an image layer's value is a key here).
  const [customImages, setCustomImages] = useState<Record<string, CustomFile>>({});
  /** False once this tab has unmounted (set by the unmount cleanup that
   *  releases `savedAssetsRef`): every asset commit checks it (#432). */
  const alive = useRef(true);
  // The layers that DRAW: enabled, values applied, page art bound to the
  // loaded slots. What the preview (through useSettledQr), the hit boxes, the
  // drag targets and the exports all plan from.
  const drawLayers = useMemo(() => withPageArt(
    rows.filter(rowDraws).map((r) => r.layer),
    !!texture, !!mask,
  ), [rows, texture, mask]);
  const pageOn = (role: "background" | "mask") =>
    drawLayers.some((l) => l.kind === "image" && l.role === role);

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
  /** Bumped by every drop on a slot and by its X (`texture`, `mask`), and by
   *  every master's adopt (`adopt`). */
  const runs = useRef({ texture: 0, mask: 0, adopt: 0 });
  /** sameDocument that also takes the newest run of `kind`: of two drops on a
   *  slot, or two masters' adopts, only the newer commits, whichever decode
   *  finishes last (#686, #687). */
  const newestRun = (kind: "texture" | "mask" | "adopt") => {
    const run = ++runs.current[kind];
    const sameDoc = sameDocument();
    return () => sameDoc() && run === runs.current[kind];
  };
  /** swapLoaded's `set` for a master's template art: only a slot still empty
   *  when the decode lands takes it (#687). */
  const fillEmpty = (set: SetSlot): SetSlot => (fn) => set((old) => old ?? fn(null));
  /** A drop by default; adoptMasterAssets passes its own `current` and `set`. */
  async function onTexture(f: File, current = newestRun("texture"), set: SetSlot = setTexture) {
    try {
      const mint = previewOnce(await readRaster(f), f);
      if (current()) { swapLoaded(set, mint); textureError.clear(); }
    } catch (err) {
      if (current()) textureError.set(t('Could not load texture "{{name}}": {{error}}', { name: f.name, error: errMsg(err) }));
    }
  }
  async function onMask(f: File, current = newestRun("mask"), set: SetSlot = setMask) {
    try {
      const mint = previewOnce(await readRaster(f), f);
      if (current()) { swapLoaded(set, mint); maskError.clear(); }
    } catch (err) {
      if (current()) maskError.set(t('Could not load mask "{{name}}": {{error}}', { name: f.name, error: errMsg(err) }));
    }
  }

  /** An image layer's well: read the dropped file into the per-id store
   *  and point the layer (its fill value, or the master's own asset) at the
   *  minted id. The previous asset's bytes are deliberately KEPT: undo can
   *  point the layer back at it (#75), until no history step can (#737). */
  // A good image clears only the load error a bad one set (#511).
  const imageError = useOwnedToast(active);
  async function onLayerImage(layer: ImageLayer, f: File) {
    try {
      const assetId = mintCustomAssetId();
      const current = sameDocument();
      const read = layer.role === "printMask" ? readPrintMask : readCustomImage;
      const mint = previewOnce(await read(f), f);
      if (alive.current && current()) {
        setCustomImages((old) => ({ ...old, [assetId]: mint() }));
        // Its own undo step: the decode lands whenever it lands, so the timing
        // window would fold it into whatever the user did last (#702).
        setContent(layer, assetId, false);
      }
      imageError.clear();
    } catch (err) {
      imageError.set(t("Could not load image: {{error}}", { error: errMsg(err) }));
    }
  }

  // Replaced art stays only while undo, redo or the bench can reach it: once
  // the stack trims it, or a new edit ends its redo, nothing can (#737). Runs
  // per undo step, not per keystroke: folded edits keep `past` and an empty
  // `future`. `gone` comes from this render's store, so art added since, whose
  // doc this render hasn't seen, is never in it. A history with no past has
  // replaced nothing yet, so an open leaves everything it unpacked.
  useEffect(() => {
    if (!past.length) return;
    const held = new Set([...past, doc, ...future].flatMap((d) => [...heldAssetIds(d.master, d.label)]));
    const gone = Object.keys(customImages).filter((id) => !held.has(id));
    if (!gone.length) return;
    for (const id of gone) URL.revokeObjectURL(customImages[id].previewUrl);
    setCustomImages((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !gone.includes(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above; doc and customImages are this render's
  }, [past, future.length]);

  /** The images the doc still names. The store also keeps replaced/cleared
   *  art so undo can bring it back (#75); the preview, the exports and Save
   *  read only this live subset, so kept art is never decoded or packed
   *  (#84). Keyed by the live-id list, so an edit that changes no image
   *  reference keeps the same object and the preview doesn't re-decode. */
  const liveIds = useMemo(() => {
    const refs = referencedAssetIds(master, label);
    return Object.keys(customImages).filter((id) => refs.has(id)).join("\n");
  }, [customImages, master, label]);
  const liveImages = useMemo(() => Object.fromEntries(
    liveIds ? liveIds.split("\n").map((id) => [id, customImages[id]]) : []), [customImages, liveIds]);
  /** The planner's asset descriptors: every image's intrinsic aspect (an
   *  SVG source's ink too, so it plans as paths), plus the page art under
   *  PAGE_ART_ID while the slots hold it. */
  const planAssetsOf = (): PlanAssets => ({
    guides,
    custom: {
      ...Object.fromEntries(Object.entries(liveImages).map(([id, c]) => [
        id,
        { aspect: c.aspect, ...(c.image.kind === "svg" ? { art: { kind: "svg" as const, svg: c.image.svg } } : {}) },
      ])),
      ...(texture ? { [PAGE_ART_ID.background]: { aspect: texture.aspect } } : {}),
      ...(mask ? { [PAGE_ART_ID.mask]: { aspect: mask.aspect } } : {}),
    },
  });
  /** The texture/mask bytes for a build, honoring the page-art layers'
   *  enabled switch by omission: a switched-off Background is "no texture"
   *  to every backend, the exports included. */
  const pageArt = (preview: boolean) => ({
    texture: !texture || !pageOn("background") ? undefined
      : preview
        ? { bytes: texture.previewBytes, kind: "png" as const }
        : { bytes: texture.bytes, kind: texture.kind },
    maskPng: !mask || !pageOn("mask") ? undefined : preview ? mask.previewBytes : mask.bytes,
  });

  /** The assets this tab holds right now, read by the unmount cleanup: a
   *  closed tab releases their thumbnails, or each one pins its file's bytes
   *  for the rest of the session (#85).
   *  `alive` goes false with it, so a decode that lands after the tab closed
   *  commits nothing: React 19 still runs a setState updater on an unmounted
   *  component, and the updater is where the thumbnail is minted (#432).
   *  A save, an open and adoptMasterAssets read it too, for the art as it
   *  is once their awaits are over. */
  const savedAssetsRef = useRef({ texture, mask, customImages });
  savedAssetsRef.current = { texture, mask, customImages };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const { texture, mask, customImages } = savedAssetsRef.current;
      for (const a of [texture, mask, ...Object.values(customImages)]) if (a) URL.revokeObjectURL(a.previewUrl);
    };
  }, []);

  /** Adopt a master's template assets under the label-delta rule: art the
   *  label already loaded wins — only EMPTY slots fall back to the master's,
   *  and image bytes fill in only for ids the store doesn't hold (checked
   *  again as they commit, so an id filled meanwhile mints no thumbnail).
   *  Slots are read from savedAssetsRef, not this render's state: a switch
   *  adopts only after its awaits (the library write), so art dropped in
   *  that window must still win (#516). Texture and mask are checked again
   *  as they commit too, and a newer adopt or open drops them, so they land
   *  only on the master that asked (#687). A late image needs no such check:
   *  it lands under its own id, which only a master naming that id reads. */
  async function adoptMasterAssets(a: MasterAssets): Promise<void> {
    const { texture, mask, customImages } = savedAssetsRef.current;
    const current = newestRun("adopt");
    await Promise.all([
      !texture && a.texture ? onTexture(assetToFile(a.texture), current, fillEmpty(setTexture)) : null,
      !mask && a.mask ? onMask(assetToFile(a.mask), current, fillEmpty(setMask)) : null,
      (async () => {
        const missing = Object.entries(a.customImages ?? {}).filter(([id]) => !customImages[id]);
        if (!missing.length) return;
        const entries = await Promise.all(missing.map(async ([id, x]) =>
          [id, await readPacked(x, readCustomImage)] as const));
        if (!alive.current) return;
        setCustomImages((prev) => ({
          ...Object.fromEntries(entries.filter(([id]) => !prev[id]).map(([id, mint]) => [id, mint()])), ...prev,
        }));
      })(),
    ]);
  }

  /** Empties both slots and the image store, for useOpenLabel.ts's
   *  resetDocument. Boot restore runs it too, so it does not bump docRun. */
  function clearArt() {
    swapLoaded(setTexture, null);
    swapLoaded(setMask, null);
    setCustomImages((old) => {
      for (const c of Object.values(old)) URL.revokeObjectURL(c.previewUrl);
      return {};
    });
  }

  /** Commits an opened label's decoded art. The open calls it right after
   *  resetDocument, in the same tick, once every asset has decoded. */
  function installArt(art: {
    texture?: () => LoadedRaster;
    mask?: () => LoadedRaster;
    images: (readonly [string, () => CustomFile])[];
  }) {
    docRun.current++;
    if (art.texture) swapLoaded(setTexture, art.texture);
    if (art.mask) swapLoaded(setMask, art.mask);
    if (art.images.length) setCustomImages(() => Object.fromEntries(art.images.map(([id, mint]) => [id, mint()])));
    // The label this replaced took its texture and mask with it, and their load errors.
    textureError.clear();
    maskError.clear();
  }

  return {
    texture, mask, customImages, liveImages, drawLayers, pageOn, pageArt, planAssetsOf, savedAssetsRef, alive,
    onTexture, onMask, onLayerImage,
    clearTexture: () => clearLoaded("texture", setTexture),
    clearMask: () => clearLoaded("mask", setMask),
    adoptMasterAssets, clearArt, installArt,
  };
}
export type LabelArt = ReturnType<typeof useLabelArt>;
