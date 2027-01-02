import { describe, expect, it } from "vitest";
import {
  ClipboardError, clipboardAssets, clipboardFontIds, copyLayers, pasteLayers,
  readClipboard, rekeyClipboardImages, writeClipboard, type LayerClipboard,
} from "../src/model/clipboard";
import { checkLabelBindings } from "../src/model/editLabel";
import type { Doc } from "../src/model/editRecords";
import type { ImageLayer, Layer, TextLayer } from "../src/model/layers";
import { placeLayers } from "../src/model/place";
import { resolveLayers } from "../src/model/resolveLayers";
import type { ImportedFont } from "../src/labelfile";

const image = (patch: Partial<ImageLayer> = {}): ImageLayer => ({
  id: "art", name: "Art", kind: "image", enabled: true, x: 10, y: 20,
  anchor: "left", asset: "", w: 40, h: 20,
  style: { fill: "#000000", layer: "metallic" }, ...patch,
});
const text = (patch: Partial<TextLayer> = {}): TextLayer => ({
  id: "words", name: "Words", kind: "text", enabled: true, x: 10, y: 20,
  anchor: "left", size: 12, align: "left", lines: [{ text: "Filled beer name", fill: "#000000", layer: "metallic" }],
  style: { fill: "#000000", layer: "metallic" }, ...patch,
});
const doc = (): Doc => ({
  master: { formatVersion: 3, id: "master", name: "Master",
    physical: { labelWidthIn: 6, labelHeightIn: 4, bleedIn: 0.1, canDiameterIn: 2.6 },
    guides: { left: 30, center: "auto", right: 30, top: 20, bottom: 20 }, layers: [], variants: [] },
  label: { formatVersion: 3, masterId: "master", enabledVariants: [], values: {} },
});
const clip = (layers: Layer[]): LayerClipboard => clipboardAssets(copyLayers(layers, layers.map((l) => l.id), {}), {});
const family = "imported:0123456789abcdef0123456789abcdef" as const;
const face = { name: "font.ttf", bytes: new Uint8Array([0, 1, 2, 255]) };
const font: ImportedFont = { family: "Test face", faces: { regular: face, semibold: face, bold: face } };

describe("copyLayers", () => {
  it("keeps filled content in draw order and snapshots inherited typefaces", () => {
    const layers = [text(), image(), text({ id: "other" })];
    const copied = copyLayers(layers, ["other", "words"], {}, { fontFamily: "barlow-condensed" });
    expect(copied.layers.map((l) => l.id)).toEqual(["words", "other"]);
    expect(copied.layers[0]).toMatchObject({ lines: text().lines, fontFamily: "barlow-condensed" });
    (copied.layers[0] as TextLayer).lines[0].text = "Changed";
    expect((layers[0] as TextLayer).lines[0].text).toBe("Filled beer name");
  });

  it("detaches external bindings and guides at measured model coordinates, subtracting bleed", () => {
    const layer = image({ binding: { to: "absent", side: "right", gap: 5 }, guideY: "bottom", y: -10 });
    const copied = copyLayers([layer], [layer.id], new Map([[layer.id, { x: 104.56, y: 204.56, w: 40, h: 20 }]]), { bleed: 4.56 });
    const pasted = copied.layers[0];
    expect(pasted.binding).toBeFalsy();
    expect(pasted.guideX).toBe("none");
    expect(pasted.guideY).toBe("none");
    expect(placeLayers([pasted], () => ({ w: 40, h: 20 })).get(layer.id)).toEqual({ x: 100, y: 200, w: 40, h: 20 });
  });

  it.each(["top", "bottom", "left", "right"] as const)("detaches %s bindings without moving rotated or anchored art", (side) => {
    const layer = image({ rotation: 90, anchor: "center", binding: { to: "absent", side, gap: 8 } });
    const box = { x: side === "left" || side === "right" ? 100 : -10, y: side === "left" || side === "right" ? 20 : 200, w: 40, h: 20 };
    const copied = copyLayers([layer], ["art"], { art: box });
    expect(placeLayers(copied.layers, () => ({ w: 40, h: 20 })).get("art")).toEqual(box);
    expect(copied.layers[0].anchor).toBe("center");
  });

  it("requires measurements only for detached bindings or guides", () => {
    expect(copyLayers([image()], ["art"], {}).layers).toEqual([image()]);
    expect(() => copyLayers([image({ y: { below: "missing", gap: 0 } })], ["art"], {})).toThrow(ClipboardError);
    expect(() => copyLayers([image({ guideX: "center" })], ["art"], {})).toThrow(ClipboardError);
    const pair = [image(), image({ id: "bound", y: { below: "art", gap: 3 } })];
    expect(copyLayers(pair, ["art", "bound"], {}).layers).toEqual(pair);
  });

  it("rejects page-art instead of changing shared slot semantics", () => {
    expect(() => copyLayers([image({ role: "background" })], ["art"], {})).toThrow(ClipboardError);
    expect(() => copyLayers([image({ role: "mask" })], ["art"], {})).toThrow(ClipboardError);
  });
});

describe("pasteLayers", () => {
  it("pastes into label, remaps both binding formats, reserves dormant and variant ids, and replays prepared ids", () => {
    const before = doc();
    before.master.layers = [image()];
    before.master.variants = [{ id: "off", name: "Off", layers: { "image-paste-1": image({ id: "image-paste-1" }) } }];
    before.label.values["image-paste-2"] = "old";
    before.label.overrides = { "image-paste-3": { x: 1 } };
    before.label.dormant = { values: { "image-paste-4": "benched" }, variants: [] };
    const payload = clip([image(), image({ id: "below", y: { below: "art", gap: 5 } }), image({ id: "right", binding: { to: "art", side: "right", gap: 3 } })]);
    const result = pasteLayers(before, payload, ["image-paste-5", "image-paste-6", "image-paste-7"]);
    expect(result).toEqual(pasteLayers(before, payload, result.ids));
    for (let i = 1; i <= 4; i++) {
      expect(() => pasteLayers(before, payload, [`image-paste-${i}`, "free-a", "free-b"])).toThrow(ClipboardError);
    }
    expect(result.doc.master).toBe(before.master);
    expect(result.ids).toEqual(["image-paste-5", "image-paste-6", "image-paste-7"]);
    expect(result.doc.label.overrides?.[result.ids[1]].y).toEqual({ below: result.ids[0], gap: 5 });
    expect(result.doc.label.overrides?.[result.ids[2]].binding).toEqual({ to: result.ids[0], side: "right", gap: 3 });
    const resolved = resolveLayers(result.doc.master, [], {}, result.doc.label.overrides);
    // The pre-existing unknown override still warns; none of the pasted layers does.
    expect(resolved.warnings).toEqual(['Label overrides unknown layer "image-paste-3"; skipped.']);
    expect(checkLabelBindings(result.doc)).toBe(result.doc);
    expect(pasteLayers(result.doc, payload).ids.every((id) => !result.ids.includes(id))).toBe(true);
  });

  it("retains the resolved code value without destination field expansion", () => {
    const qr: Layer = { ...image(), id: "qr", kind: "qr", value: "https://example.com/beer", format: "https://example.com/{words|slug}", size: 40, qrStyle: "square" };
    const payload = clipboardAssets(copyLayers([text({ lines: [{ text: "Beer", fill: "#000000", layer: "metallic" }] }), qr], ["qr"], {}), {});
    const result = pasteLayers(doc(), payload);
    expect(result.doc.label.overrides?.[result.ids[0]]).not.toHaveProperty("format");
    const resolved = resolveLayers(result.doc.master, [], {}, result.doc.label.overrides);
    expect(resolved.warnings).toEqual([]);
    expect(resolved.layers[0]).toMatchObject({ value: "https://example.com/beer" });
  });

  it("remaps copied text references while freezing external transformed values", () => {
    const qr: Layer = { ...image(), id: "code", kind: "qr", value: "BEER/filled-beer-name", format: "{outside|upper}/{words|slug}", size: 40, qrStyle: "square" };
    const outside = text({ id: "outside", lines: [{ text: "Beer", fill: "#000000", layer: "metallic" }] });
    const payload = clipboardAssets(copyLayers([text(), outside, qr], ["words", "code"], {}), {});
    const result = pasteLayers(doc(), readClipboard(writeClipboard(payload))!);
    expect(result.doc.label.overrides?.[result.ids[1]]).toMatchObject({ value: `BEER/{${result.ids[0]}|slug}` });
    const resolved = resolveLayers(result.doc.master, [], {}, result.doc.label.overrides);
    expect(resolved.warnings).toEqual([]);
    expect(resolved.layers[1]).toMatchObject({ value: "BEER/filled-beer-name" });
  });
});

describe("clipboard assets", () => {
  it("carries only referenced images and fonts and rekeys shared images once", () => {
    const base = copyLayers([image({ asset: "source" }), image({ id: "mask", asset: "source", role: "printMask" }), text()], ["art", "mask", "words"], {}, { fontFamily: family });
    expect([...clipboardFontIds(base)]).toEqual([family]);
    const payload = clipboardAssets(base, { source: { name: "logo.png", bytes: new Uint8Array([0, 127, 255]) }, unused: face }, { [family]: font });
    expect(Object.keys(payload.images)).toEqual(["source"]);
    const rekeyed = rekeyClipboardImages(payload, ["taken"]);
    const art = rekeyed.clip.layers[0] as ImageLayer;
    expect(art.asset).not.toBe("source");
    expect((rekeyed.clip.layers[1] as ImageLayer).asset).toBe(art.asset);
    expect(rekeyed.images[art.asset]).toEqual({ name: "logo.png", bytes: new Uint8Array([0, 127, 255]) });
    expect((payload.layers[0] as ImageLayer).asset).toBe("source");
    expect(readClipboard(writeClipboard(payload))).toEqual(payload);
  });

  it("refuses missing dependencies instead of silently using destination assets or fonts", () => {
    const base = copyLayers([image({ asset: "lost" })], ["art"], {});
    expect(() => clipboardAssets(base, {})).toThrow(ClipboardError);
    const typed = copyLayers([text()], ["words"], {}, { fontFamily: family });
    expect(() => clipboardAssets(typed, {})).toThrow(ClipboardError);
    expect(readClipboard(JSON.stringify({ ...base, images: {} }))).toBeNull();
  });
});

describe("readClipboard", () => {
  it("round trips filled layers losslessly", () => {
    const payload = clip([image(), text()]);
    expect(readClipboard(writeClipboard(payload))).toEqual(payload);
  });

  it.each([
    { format: "other", layers: [] },
    { layers: {} },
    { layers: [image({ kind: "bad" as "image" })] },
    { layers: [image(), image()] },
    { layers: [image({ role: "background" })] },
    { layers: [image({ role: "mask" })] },
    { layers: [image({ binding: { to: "missing", side: "bottom", gap: 1 } })] },
    { layers: [image({ guideX: "center" })] },
    { layers: [image({ w: 1e30 })] },
    { layers: [image({ w: -1 })] },
    { layers: [text({ fontFamily: "missing" as "poppins" })] },
    { layers: [image({ asset: "lost" })] },
    { layers: [image({ asset: "source" })], images: { source: { name: "x", base64: "???" } } },
    { layers: [image({ id: "__proto__" })] },
    { layers: [image({ binding: { to: "art", side: "right", gap: 0 } })] },
    { layers: [text({ fontFamily: family })], fonts: { [family]: { family: "Bad", faces: {} } } },
    { layers: [] },
    { layers: [text()] },
    { layers: [image({ asset: "source" })], images: { source: { name: "../bad.png", base64: "AQ==" } } },
    { layers: [image({ asset: "source" })], images: { source: { name: "folder\\\\bad.png", base64: "AQ==" } } },
    { layers: [image({ asset: "source" })], images: { source: { name: ".DS_Store", base64: "AQ==" } } },
    { layers: [image()], images: { unused: { name: "unused.png", base64: "AQ==" } } },
    { layers: [image({ asset: "source" })], images: { source: { name: "empty.png", base64: "" } } },
  ])("rejects malformed or unsafe input %#", (patch) => {
    expect(readClipboard(JSON.stringify({ format: "label-lab/layers@1", boxes: {}, images: {}, ...patch }))).toBeNull();
  });

  it("rejects prototype keys, excessive depth, nonfinite numbers, huge payloads and layer counts", () => {
    expect(readClipboard('{"format":"label-lab/layers@1","layers":[],"boxes":{},"images":{},"__proto__":{}}')).toBeNull();
    expect(readClipboard('{"format":"label-lab/layers@1","layers":[],"boxes":{},"images":{},"n":1e999}')).toBeNull();
    expect(readClipboard(" ".repeat(64 * 1024 * 1024 + 1))).toBeNull();
    expect(readClipboard(JSON.stringify({ ...clip([image()]), layers: Array.from({ length: 1001 }, (_, i) => image({ id: String(i) })) }))).toBeNull();
    expect(readClipboard('{"format":"label-lab/layers@1","layers":[],"boxes":{},"images":{},"deep":' + '['.repeat(40) + '0' + ']'.repeat(40) + '}')).toBeNull();
  });
});
