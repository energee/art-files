// label-render.d.ts — the types of dist-render/label-render.js, the bundle of
// plates.ts that another site vendors. build:render copies this file next to
// the bundle verbatim. tests/render-bundle.test.ts has a compile-time check
// (run by tsc --noEmit) that these declarations and plates.ts's exports are
// assignable to each other, so a change to one without the other fails tsc.
type Faces = { regular: Uint8Array; semibold: Uint8Array; bold: Uint8Array };
/** The caller's bytes for each bundled family the label may draw with. */
export type FontBytes = Record<"poppins" | "barlow-condensed" | `imported:${string}`, Faces>;
/** The master a .label names, for the caller to pick a .master by; undefined
 *  for a v1 label, which names none. Throws on bytes that are not a .label. */
export declare function labelMasterId(label: Uint8Array): string | undefined;
/** The art plate, and the mask plate when the label or master carries mask
 *  art (null otherwise), each at most `maxArea` pixels and 300 dpi. Throws on a
 *  v1/v2 label, a layer that does not resolve, an image or font family no file
 *  or `fonts` supplies. */
export declare function renderLabelPlates(input: {
  label: Uint8Array;
  master: Uint8Array;
  fonts: FontBytes;
  maxArea: number;
}): Promise<{ art: OffscreenCanvas; mask: OffscreenCanvas | null }>;
