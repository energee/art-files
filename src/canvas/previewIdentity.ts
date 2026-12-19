import type { CanvasAssets } from "./draw";
import type { FontFamilyId } from "../fontCatalog";

/** Retain original byte identities, without hashing or opening storage in 2D. */
export const previewIdentities = new WeakMap<CanvasAssets, {
  family: FontFamilyId;
  images: ReadonlyMap<CanvasImageSource, Uint8Array>;
}>();
