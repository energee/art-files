// model-resolve-layers.test.ts — the v3 resolver: master layers + enabled
// variant diffs (enable order) + label overrides + values → the
// layer list the renderer measures and places. No relative-y resolution
// here (that needs measured heights); format refs in barcode/qr values
// expand over the text layers' plain text.
import { describe, expect, it } from "vitest";
import { exportBase, resolveLayers, valueOf, withStoredValue } from "../src/model/resolveLayers";
import { uppercaseOf } from "../src/model/layers";
import { lolevMaster } from "./fixtures/lolevMaster";
import type {
  BarcodeLayer, ImageLayer, Layer, QrLayer, TextLayer, TextLine,
} from "../src/model/layers";
import { GOLD } from "./legacy/layout";

const line = (text: string): TextLine => ({ text, fill: GOLD, layer: "metallic" });
const byId = <T extends Layer = Layer>(layers: Layer[], id: string) =>
  layers.find((l) => l.id === id) as T;
const masterLogoY = () => byId(lolevMaster().layers, "logo").y;
/** The master's layers as they resolve with nothing filled: only the qr
 *  changes, its {name|slug} ref expanding through the blank name's
 *  placeholder ("Name" → "name"). */
const bare = (): Layer[] => lolevMaster().layers.map((l) =>
  l.id === "qr"
    ? { ...l, value: "https://lolev.beer/beer/name", format: "https://lolev.beer/beer/{name|slug}" }
    : l);

describe("resolveLayers", () => {
  it("Lolev alone is its own layers; collab on appends the three collab layers after them", () => {
    const off = resolveLayers(lolevMaster(), [], {});
    expect(off.warnings).toEqual([]);
    expect(off.errors).toEqual({});
    expect(off.layers).toEqual(bare());
    const on = resolveLayers(lolevMaster(), ["collab"], {});
    expect(on.layers.slice(0, -3)).toEqual(bare());
    expect(on.layers.slice(-3).map((l) => l.id)).toEqual(["collabLead", "collabLeft", "collabCenter"]);
    expect(byId<ImageLayer>(on.layers, "collabLeft").y).toEqual({ below: "collabLead", gap: 8 - 0.35 * 9 });
  });

  it("warns on an unknown variant id and skips it", () => {
    const r = resolveLayers(lolevMaster(), ["nope"], {});
    expect(r.warnings.join(" ")).toMatch(/nope/);
    expect(r.layers).toEqual(bare());
  });

  it("a variant's y override on the logo wins, last-enabled first", () => {
    const m = lolevMaster();
    m.variants.push(
      { id: "lift", name: "Lift", layers: { logo: { y: 100 } } },
      { id: "drop", name: "Drop", layers: { logo: { y: 200 } } },
    );
    expect(byId(resolveLayers(m, ["lift"], {}).layers, "logo").y).toBe(100);
    expect(byId(resolveLayers(m, ["lift", "drop"], {}).layers, "logo").y).toBe(200);
    expect(byId(resolveLayers(m, ["drop", "lift"], {}).layers, "logo").y).toBe(100);
    expect(byId(resolveLayers(m, [], {}).layers, "logo").y).toBe(masterLogoY());
  });

  it("never mutates the master", () => {
    const m = lolevMaster();
    m.variants.push({ id: "lift", name: "Lift", layers: { logo: { y: 100 } } });
    resolveLayers(m, ["lift"], { name: [line("X")] }, { abv: { size: 30 } });
    expect(m).toEqual({ ...lolevMaster(), variants: [...lolevMaster().variants,
      { id: "lift", name: "Lift", layers: { logo: { y: 100 } } }] });
  });

  it("a variant-added layer appends only while its variant is on", () => {
    const m = lolevMaster();
    const extra: TextLayer = {
      id: "extra", name: "Extra", kind: "text", enabled: true, x: 10, anchor: "left", y: 10,
      size: 9, align: "left", lines: [line("extra")], style: { fill: GOLD, layer: "metallic" },
    };
    m.variants.push({ id: "more", name: "More", layers: { extra } });
    expect(resolveLayers(m, ["more"], {}).layers.at(-1)).toEqual(extra);
    expect(resolveLayers(m, [], {}).layers.some((l) => l.id === "extra")).toBe(false);
  });

  it("label overrides apply after the variants", () => {
    const m = lolevMaster();
    m.variants.push({ id: "lift", name: "Lift", layers: { logo: { y: 100 } } });
    const r = resolveLayers(m, ["lift"], {}, { logo: { y: 5 }, abv: { style: { fill: "#FF0000" } } });
    expect(byId(r.layers, "logo").y).toBe(5);
    const abv = byId<TextLayer>(r.layers, "abv");
    expect(abv.style).toEqual({ ...byId<TextLayer>(lolevMaster().layers, "abv").style, fill: "#FF0000" });
  });

  it("an override with an unknown id warns unless it is a whole layer, which appends", () => {
    const extra: TextLayer = {
      id: "custom-z", name: "Z", kind: "text", enabled: true, x: 10, anchor: "left", y: 10,
      size: 9, align: "left", lines: [line("z")], style: { fill: GOLD, layer: "metallic" },
    };
    const r = resolveLayers(lolevMaster(), [], {}, { "custom-z": extra, ghost: { y: 1 } });
    expect(r.layers.at(-1)).toEqual(extra);
    expect(r.warnings.join(" ")).toMatch(/ghost/);
  });

  it("fills values by id after complete label snapshots reorder template and variant layers", () => {
    const master = lolevMaster();
    const name = byId<TextLayer>(master.layers, "name");
    const local: TextLayer = { ...name, id: "local", name: "Local" };
    const result = resolveLayers(master, ["collab"], {
      name: "Moved name", local: "Local content", collabLeft: "variant-image",
      volume: "Shifted volume", retired: "Dormant content",
    }, {
      name: { ...name, x: 24 },
      local,
      collabLeft: { ...byId<ImageLayer>(resolveLayers(master, ["collab"], {}).layers, "collabLeft"), w: 60 },
    });
    expect(result.warnings).toEqual([]);
    expect(result.errors).toEqual({});
    expect(result.layers.slice(-3).map((l) => l.id)).toEqual(["name", "local", "collabLeft"]);
    expect(byId<TextLayer>(result.layers, "name").lines[0].text).toBe("Moved name");
    expect(byId<TextLayer>(result.layers, "local").lines[0].text).toBe("Local content");
    expect(byId<TextLayer>(result.layers, "volume").lines[0].text).toBe("Shifted volume");
    expect(byId<ImageLayer>(result.layers, "collabLeft").asset).toBe("variant-image");
    expect(byId<QrLayer>(result.layers, "qr").value).toBe("https://lolev.beer/beer/moved-name");
    expect(result.layers.some((l) => l.id === "retired")).toBe(false);
    expect(name.lines).toEqual(byId<TextLayer>(lolevMaster().layers, "name").lines);
  });

  it("fills the first matching layer when an old partial override aliases another id", () => {
    const master = lolevMaster();
    const first = byId<TextLayer>(master.layers, "name");
    const second = byId<TextLayer>(master.layers, "volume");
    master.layers = [first, second];
    const result = resolveLayers(master, [], { volume: "First match" }, { name: { id: "volume" } });
    expect(result.errors).toEqual({});
    expect((result.layers[0] as TextLayer).lines[0].text).toBe("First match");
    expect((result.layers[1] as TextLayer).lines).toEqual(second.lines);
  });

  it("values fill a text layer's lines, an image's asset and a barcode's value", () => {
    const r = resolveLayers(lolevMaster(), ["collab"], {
      name: [line("Peregrine")], collabLeft: "asset-1", barcode: "036000291452",
    });
    expect(r.errors).toEqual({});
    expect(byId<TextLayer>(r.layers, "name").lines).toEqual([line("Peregrine")]);
    expect(byId<ImageLayer>(r.layers, "collabLeft").asset).toBe("asset-1");
    expect(byId<BarcodeLayer>(r.layers, "barcode").value).toBe("036000291452");
  });

  it("a string value on a number input becomes one line in the layer's style", () => {
    const r = resolveLayers(lolevMaster(), [], { abv: "6.5" });
    expect(r.errors).toEqual({});
    expect(byId<TextLayer>(r.layers, "abv").lines).toEqual([{ text: "6.5", fill: GOLD, layer: "metallic" }]);
  });

  it("an out-of-range abv lands in errors and the layer keeps the master's lines", () => {
    const r = resolveLayers(lolevMaster(), [], { abv: [line("99")] });
    expect(r.errors.abv).toMatch(/20/);
    expect(byId<TextLayer>(r.layers, "abv").lines)
      .toEqual(byId<TextLayer>(lolevMaster().layers, "abv").lines);
  });

  it("a non-numeric abv and a bad barcode check digit are errors", () => {
    const r = resolveLayers(lolevMaster(), [], { abv: "lots", barcode: "036000291453" });
    expect(r.errors.abv).toMatch(/number/i);
    expect(r.errors.barcode).toBeTruthy();
    expect(byId<BarcodeLayer>(r.layers, "barcode").value).toBe("850051366224");
  });

  it.each(["number", "code"] as const)("a hidden %s input keeps its invalid value without blocking export", (input) => {
    const master = lolevMaster();
    const abv = byId<TextLayer>(master.layers, "abv");
    abv.input = input;
    abv.symbology = "upc-a";
    const values = { abv: "not valid" };
    for (const source of ["master", "variant", "label"] as const) {
      abv.enabled = source !== "master";
      master.variants.push({ id: "hidden", name: "Hidden", layers: { abv: { enabled: false } } });
      const variants = source === "variant" ? ["hidden"] : [];
      const overrides = source === "label" ? { abv: { enabled: false } } : undefined;
      const hidden = resolveLayers(master, variants, values, overrides, { keepDisabled: true });
      expect(hidden.errors).toEqual({});
      expect(byId<TextLayer>(hidden.layers, "abv").lines[0].text).toBe("not valid");
      expect(resolveLayers(master, variants, values, overrides).layers.some((l) => l.id === "abv")).toBe(false);
      expect(resolveLayers(master, variants, values, { abv: { enabled: true } }).errors.abv).toBeTruthy();
      master.variants.pop();
    }
  });

  it("a wrong-shaped value is an error", () => {
    const r = resolveLayers(lolevMaster(), ["collab"], { name: 5 as never, collabLeft: [line("x")] });
    expect(r.errors.name).toMatch(/text/i);
    expect(r.errors.collabLeft).toMatch(/image/i);
  });

  it("fills any layer the master has; a value for an unknown id stays dormant", () => {
    // No `fillable` gate any more (docs/plans/label-first-editing.md): the
    // wordmark fills like every other layer. An id this master lacks is not an
    // error — it belongs to a master the label was rebound from.
    const r = resolveLayers(lolevMaster(), [], { wordmark: [line("X")], nope: "x" });
    expect(r.errors).toEqual({});
    expect(byId<TextLayer>(r.layers, "wordmark").lines).toEqual([line("X")]);
    expect(r.layers.some((l) => l.id === "nope")).toBe(false);
  });

  it("the qr value expands {name|slug} from the filled name, markers stripped", () => {
    const r = resolveLayers(lolevMaster(), [], { name: [line("**Peregrine** _Falcon_")] });
    expect(byId<QrLayer>(r.layers, "qr").value).toBe("https://lolev.beer/beer/peregrine-falcon");
  });

  it("a blank name expands through its placeholder, like the old displayName", () => {
    const r = resolveLayers(lolevMaster(), [], {});
    expect(byId<QrLayer>(r.layers, "qr").value).toBe("https://lolev.beer/beer/name");
  });

  it("uppercase reads from style, falls back to the legacy layer flag, and a label can turn it off", () => {
    const m = lolevMaster();
    const name = byId<TextLayer>(m.layers, "name");
    expect(name.style.uppercase).toBe(true);
    // The master's own home: caps reach the QR ref as caps-then-slug.
    expect(byId<QrLayer>(resolveLayers(m, [], { name: [line("Ultra Juice")] }).layers, "qr").value)
      .toBe("https://lolev.beer/beer/ultra-juice");
    // A label override of style.uppercase wins over the master.
    const off = resolveLayers(m, [], {}, { name: { style: { uppercase: false } } });
    expect(byId<TextLayer>(off.layers, "name").style.uppercase).toBe(false);
    expect(uppercaseOf(byId<TextLayer>(off.layers, "name"))).toBe(false);
    // A master authored before the move still draws in caps.
    const legacy = lolevMaster();
    const ln = byId<TextLayer>(legacy.layers, "name");
    delete ln.style.uppercase;
    ln.uppercase = true;
    expect(uppercaseOf(byId<TextLayer>(resolveLayers(legacy, [], {}).layers, "name"))).toBe(true);
  });

  it("cleans control characters out of a stored text value before anything reads it (#282)", () => {
    // A .label or CLI value never passes the editor's paste handler: the tab
    // must not reach validation, a {ref} expansion (the QR would encode it)
    // or the title, not just the drawing.
    const r = resolveLayers(lolevMaster(), [], { name: [line("Hops\tCitra\u0001")] }, { qr: { value: "{name}" } });
    expect(byId<TextLayer>(r.layers, "name").lines.map((l) => l.text)).toEqual(["Hops Citra"]);
    expect(byId<QrLayer>(r.layers, "qr").value).toBe("HOPS CITRA"); // name draws uppercase
  });

  it("a decomposed and a composed spelling of one name give the same {name|slug} (#788)", () => {
    const qr = (name: string) =>
      byId<QrLayer>(resolveLayers(lolevMaster(), [], { name: [line(name)] }).layers, "qr").value;
    expect(qr("Cafe\u0301 Ole\u0301")).toBe(qr("Caf\u00e9 Ol\u00e9"));
  });

  it("keeps the unexpanded template in `format` so an editor never round-trips the expansion", () => {
    const r = resolveLayers(lolevMaster(), [], { name: [line("Ultra Juice")] });
    const q = byId<QrLayer>(r.layers, "qr");
    expect(q.value).toBe("https://lolev.beer/beer/ultra-juice");
    expect(q.format).toBe("https://lolev.beer/beer/{name|slug}");
    // A value with no refs needs no template: nothing to round-trip.
    expect(byId<BarcodeLayer>(r.layers, "barcode").format).toBeUndefined();
  });

  it("a ref to a missing layer keeps its literal and warns", () => {
    const m = lolevMaster();
    byId<QrLayer>(m.layers, "qr").value = "x/{ghost}";
    const r = resolveLayers(m, [], {});
    expect(byId<QrLayer>(r.layers, "qr").value).toBe("x/{ghost}");
    expect(r.warnings.join(" ")).toMatch(/ghost/);
  });

  it("drops layers switched off by the master, a variant or the label", () => {
    const m = lolevMaster();
    byId(m.layers, "qr").enabled = false;
    m.variants.push({ id: "quiet", name: "Quiet", layers: { volume: { enabled: false } } });
    const ids = resolveLayers(m, ["quiet"], {}, { wordmark: { enabled: false } }).layers.map((l) => l.id);
    expect(ids).not.toContain("qr");
    expect(ids).not.toContain("volume");
    expect(ids).not.toContain("wordmark");
    expect(ids).toContain("name");
  });
});

describe("valueOf", () => {
  it("reads each kind's content", () => {
    const r = resolveLayers(lolevMaster(), ["collab"], { name: [line("P")], collabLeft: "a1" });
    expect(valueOf(byId(r.layers, "name"))).toEqual([line("P")]);
    expect(valueOf(byId(r.layers, "collabLeft"))).toBe("a1");
    expect(valueOf(byId(r.layers, "barcode"))).toBe("850051366224");
    expect(valueOf(byId(r.layers, "qr"))).toBe("https://lolev.beer/beer/p");
  });
});

// #128/#129: the resolver drops an invalid value (the canvas never draws it),
// so the fill field puts the STORED value back for display only.
describe("withStoredValue", () => {
  it("shows the stored invalid code and number the resolver rejected", () => {
    const r = resolveLayers(lolevMaster(), [], { barcode: "ABC123", abv: "-3" });
    expect(r.errors.barcode).toBeTruthy();
    expect(r.errors.abv).toBe("Must be at least 0.");
    const barcode = byId<BarcodeLayer>(r.layers, "barcode");
    expect(barcode.value).not.toBe("ABC123"); // resolution is unchanged
    const shown = withStoredValue(barcode, "ABC123") as BarcodeLayer;
    expect(shown.value).toBe("ABC123");
    expect(shown.format).toBeUndefined();
    const abv = withStoredValue(byId(r.layers, "abv"), "-3") as TextLayer;
    expect(abv.lines[0].text).toBe("-3");
  });
  it("leaves the layer alone for a value of the wrong shape", () => {
    const barcode = byId(lolevMaster().layers, "barcode");
    expect(withStoredValue(barcode, [line("x")])).toBe(barcode);
  });
});

describe("exportBase (#618)", () => {
  const named = (text: string): Layer[] => [{
    kind: "text", id: "name", name: "Name", enabled: true, x: 0, y: 0, anchor: "left",
    lines: [{ text, fill: "#000000", layer: "white" }], size: 10, align: "left",
    style: { fill: "#000000", layer: "white" },
  }];

  it("cuts a long title's slug at the last word boundary within 40 characters", () => {
    const long = "Labradorite Haze Double IPA with Citra and Mosaic Hops Brewed for the Long Winter Nights";
    expect(exportBase(named(long))).toBe("labradorite-haze-double-ipa-with-citra");
  });

  it("keeps a short slug whole, hard-cuts one unbroken word, and falls back to label", () => {
    expect(exportBase(named("Hop Drop"))).toBe("hop-drop");
    expect(exportBase(named("x".repeat(60)))).toBe("x".repeat(40));
    expect(exportBase(named(""))).toBe("label");
  });
});
