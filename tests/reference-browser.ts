import { requestMasterPreview } from "../src/components/masterPreviewRender";
import { lolevMaster } from "./fixtures/lolevMaster";

export interface ReferenceInput {
  collab: boolean;
  mode: "label" | "mask";
  alteration: "none" | "remove-logo" | "move-type" | "recolor-type";
  sources: Record<string, { name: string; bytes: number[] }>;
  pixel: number[];
}

declare global {
  interface Window { renderLabelReference(input: ReferenceInput): Promise<string> }
}

// Loaded by Vite in the private test page, not Vitest's Node/SSR transform.
// Static imports retain the real renderer's complete dependency graph.
window.renderLabelReference = async ({ collab, mode, alteration, sources, pixel }) => {
  const master = lolevMaster();
  if (alteration === "remove-logo") master.layers.find(layer => layer.id === "logo")!.enabled = false;
  const wordmark = master.layers.find(layer => layer.id === "wordmark")!;
  if (alteration === "move-type") wordmark.x += 2;
  if (alteration === "recolor-type" && wordmark.kind === "text") {
    wordmark.style.fill = "#FF0000";
    wordmark.lines = wordmark.lines.map(line => ({ ...line, fill: "#FF0000" }));
  }
  const images = Object.fromEntries(Object.entries(sources).map(([id, asset]) =>
    [id, { name: asset.name, bytes: new Uint8Array(asset.bytes) }]));
  images.left = { name: "left.png", bytes: new Uint8Array(pixel) };
  images.center = { name: "center.png", bytes: new Uint8Array(pixel) };
  const request = requestMasterPreview({ master, label: {
    formatVersion: 3, masterId: master.id, enabledVariants: collab ? ["collab"] : [], values: {},
    overrides: { collabLeft: { asset: "left" }, collabCenter: { asset: "center" } },
  }, assets: { customImages: images } }, 1600, new AbortController().signal, mode);
  try {
    const canvas = await request.promise;
    return canvas.toDataURL("image/png").split(",")[1];
  } finally { request.release(); }
};
