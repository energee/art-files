// model-files.test.ts — the v3 .master / .label containers (model/files.ts):
// the same ZIP layout as before (master.json / label.json + role dirs), a
// v1 master.json refused on open, a v2 label.json handed back as `v2`
// (it needs the master to convert), a v1 config.json handed back raw, and
// unapproved saves that still write v3, and approved saves guarded by v4.
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  masterNameFromFile, packLabel, packMaster, parseLabel, serializeLabel, serializeMaster, unpackLabel, unpackMaster,
} from "../src/model/files";
import { lolevMaster as lolevV3 } from "./fixtures/lolevMaster";
import { defaultConfig } from "../src/defaults";
import type { LabelFile } from "../src/model/layers";
import { readFileSync } from "node:fs";
import { readImportedFont } from "../src/fontImport";

const png = (b: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, b]);

describe(".master v3 container", () => {
  it("round-trips master.json and every asset role byte-for-byte", () => {
    const m = lolevV3();
    const assets = {
      texture: { name: "rock.png", bytes: png(1) }, mask: { name: "metal.png", bytes: png(2) },
      customImages: { art1: { name: "badge.svg", bytes: strToU8("<svg/>") } },
    };
    const { master, assets: a } = unpackMaster(packMaster(m, assets));
    expect(master).toEqual(m);
    expect(a).toEqual(assets);
  });

  it("skips directory entries a Finder / zip -r re-zip adds (#100)", () => {
    const { assets } = unpackMaster(zipSync({
      "master.json": strToU8(serializeMaster(lolevV3())),
      "texture/": new Uint8Array(0),
      "texture/rock.png": png(1),
      "mask/": new Uint8Array(0),
      "mask/metal.png": png(2),
    }));
    expect(assets.texture).toEqual({ name: "rock.png", bytes: png(1) });
    expect(assets.mask).toEqual({ name: "metal.png", bytes: png(2) });
  });

  it("opens a legacy JSON-only master behind a UTF-8 BOM or leading whitespace (#101)", () => {
    const json = serializeMaster(lolevV3());
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8(json)]);
    for (const bytes of [bom, strToU8(`\n  ${json}`), strToU8(`\r\n\t${json}`)]) {
      const { master, assets } = unpackMaster(bytes);
      expect(master).toEqual(lolevV3());
      expect(assets).toEqual({});
    }
  });

  // v1 masters are refused, not converted: the converter only lives on in
  // Label Lab 0.1.116, which opens one and saves it as v3.
  it("refuses a v1 master, JSON-only or zipped, naming the version that updates it", () => {
    const v1 = strToU8(JSON.stringify({ formatVersion: 1, id: "old", name: "Old" }));
    const message = "This master is from Label Lab 0.1.36 or earlier. Open it in Label Lab 0.1.116 and save it to update it.";
    expect(() => unpackMaster(v1)).toThrow(message);
    expect(() => unpackMaster(zipSync({ "master.json": v1 }))).toThrow(message);
  });

  it("saves always write v3", () => {
    expect(JSON.parse(serializeMaster(lolevV3())).formatVersion).toBe(3);
  });

  it("rejects a ZIP with no master.json, and an unsupported version, loudly", () => {
    expect(() => unpackMaster(zipSync({ "label.json": strToU8("{}") }))).toThrow(/master/i);
    expect(() => unpackMaster(strToU8('{"formatVersion":9}'))).toThrow(/newer version of Captiva/);
    expect(() => unpackMaster(strToU8('{"formatVersion":2}'))).toThrow(/formatVersion/);
    expect(() => unpackMaster(new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9]))).toThrow();
  });
});

describe("wrong document formats", () => {
  it.each([
    ["PNG", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])],
    ["JPEG", new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
    ["GIF", strToU8("GIF89a")],
    ["WebP", strToU8("RIFF1234WEBP")],
    ["SVG", strToU8('\ufeff <?xml version="1.0"?>\n<!-- artwork --><svg xmlns="http://www.w3.org/2000/svg"/>')],
  ])("recognizes %s content and directs artwork to an image layer", (_kind, bytes) => {
    for (const open of [unpackMaster, unpackLabel])
      expect(() => open(bytes)).toThrow(/image.*Browse.*image layer/);
  });

  it("distinguishes an exported PDF from an editable document", () => {
    for (const open of [unpackMaster, unpackLabel])
      expect(() => open(strToU8("%PDF-1.7\n"))).toThrow(/PDF.*\.label.*Open Label.*\.master.*Open Master/);
  });

  it("directs a valid document archive to the matching Open command", () => {
    const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, {});
    expect(() => unpackMaster(label)).toThrow(/label document.*Open Label/);
    expect(() => unpackLabel(packMaster(lolevV3(), {}))).toThrow(/master document.*Open Master/);
    const legacy = zipSync({ "config.json": strToU8(JSON.stringify({ version: 1, ...defaultConfig() })) });
    expect(() => unpackMaster(legacy)).toThrow(/label document.*Open Label/);
  });

  it("explains that an unrelated ZIP has no document without claiming it is damaged", () => {
    const zip = zipSync({ "print.pdf": strToU8("%PDF-1.7\n") });
    expect(() => unpackMaster(zip)).toThrow(/ZIP has no master document.*\.master/);
    expect(() => unpackLabel(zip)).toThrow(/ZIP has no label document.*\.label/);
  });

  it("still identifies a truncated document as damaged rather than the wrong kind", () => {
    const bytes = packMaster(lolevV3(), {});
    for (const open of [unpackMaster, unpackLabel])
      expect(() => open(bytes.subarray(0, bytes.length - 22))).toThrow(/damaged or incomplete.*backup/);
  });
});

describe(".label v3 container", () => {
  const label: LabelFile = {
    formatVersion: 3, masterId: "lolev", masterHint: "Lolev", enabledVariants: ["collab"],
    values: { name: [{ text: "Peregrine", fill: "#F3CD80", layer: "metallic" }], collabLeft: "a1" },
    overrides: { logo: { y: 5 } },
    dormant: { values: { old: "v" }, variants: ["retired"] },
  };

  it("round-trips label.json and assets", () => {
    const u = unpackLabel(packLabel(label, {
      texture: { name: "rock.png", bytes: png(1) },
      customImages: { a1: { name: "m.svg", bytes: strToU8("<svg/>") } },
    }));
    expect(u.label).toEqual(label);
    expect(u.v2).toBeUndefined();
    expect(u.legacy).toBeUndefined();
    expect(u.assets.texture).toEqual({ name: "rock.png", bytes: png(1) });
    expect(u.assets.customImages).toEqual({ a1: { name: "m.svg", bytes: strToU8("<svg/>") } });
  });

  it("a v2 label.json comes back as v2 (the master converts it)", () => {
    const u = unpackLabel(zipSync({ "label.json": strToU8(JSON.stringify(
      { formatVersion: 2, masterId: "lolev", enabledVariants: [], values: { name: "X" } })) }));
    expect(u.v2).toMatchObject({ formatVersion: 2, masterId: "lolev", values: { name: "X" } });
    expect(u.label).toBeUndefined();
    expect(u.legacy).toBeUndefined();
  });

  it("a v1 config.json comes back as the legacy JSON string", () => {
    const u = unpackLabel(zipSync({ "config.json": strToU8(JSON.stringify({ version: 1, ...defaultConfig() })) }));
    expect(JSON.parse(u.legacy!).version).toBe(1);
    expect(u.label).toBeUndefined();
    expect(u.v2).toBeUndefined();
  });

  it("parseLabel: v3 direct, v2 tagged, v1 legacy, junk rejected", () => {
    expect(parseLabel(JSON.parse(serializeLabel(label)))).toEqual(label);
    expect(parseLabel({ formatVersion: 2, masterId: "lolev", values: {} }))
      .toEqual({ v2: { formatVersion: 2, masterId: "lolev", enabledVariants: [], values: {} } });
    expect(parseLabel({ version: 1, beerName: "x" })).toEqual({ legacy: { version: 1, beerName: "x" } });
    expect(() => parseLabel({ formatVersion: 3 })).toThrow(/masterId/);
    expect(() => parseLabel("nope")).toThrow();
  });

  it("refuses a label or master from a newer Captiva instead of treating it as legacy (#429)", () => {
    expect(() => parseLabel({ formatVersion: 5, masterId: "lolev" })).toThrow(/newer version of Captiva/);
    expect(() => parseLabel({ formatVersion: "3", masterId: "lolev" })).toThrow(/formatVersion/);
    expect(parseLabel({ formatVersion: 1, beerName: "x" })).toEqual({ legacy: { formatVersion: 1, beerName: "x" } });
    expect(() => unpackLabel(zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 5, masterId: "lolev" })) })))
      .toThrow(/newer version of Captiva/);
    expect(() => unpackMaster(strToU8('{"formatVersion":4}'))).toThrow(/newer version of Captiva/);
  });

  it("guards approved saves with v4 while retaining v3 approvals and leaving its input unchanged", () => {
    const approval = { artwork: "a".repeat(64), approvedAt: 1712123400000, dpi: 300, bleedIn: 0.125,
      cmyk: true, profile: "b".repeat(64), pair: false };
    const approved = { ...label, approval };
    const original = structuredClone(approved);
    for (const formatVersion of [3, 4]) {
      const opened = parseLabel({ ...approved, formatVersion }) as LabelFile;
      expect(opened).toEqual(approved);
      const packed = packLabel(opened, {});
      expect(JSON.parse(strFromU8(unzipSync(packed)["label.json"]))).toEqual({ ...approved, formatVersion: 4 });
      expect(unpackLabel(packed).label).toEqual(approved);
      expect(JSON.parse(serializeLabel(opened))).toEqual({ ...approved, formatVersion: 4 });
    }
    expect(approved).toEqual(original);
    const unapproved = { ...approved, approval: undefined };
    expect(JSON.parse(serializeLabel(unapproved))).toEqual(label);
    expect(unpackLabel(packLabel(unapproved, {})).label).toEqual(label);
  });

  it.each([3, 4])("rejects a malformed approval in format %s instead of dropping it", formatVersion => {
    for (const approval of [null, {}, { artwork: "a".repeat(64), approvedAt: 1, dpi: 0 }])
      expect(() => parseLabel({ ...label, formatVersion, approval })).toThrow(/approval/i);
  });

  it("serializeLabel writes v3 and drops nothing the file carries", () => {
    const j = JSON.parse(serializeLabel(label));
    expect(j.formatVersion).toBe(3);
    expect(j).toEqual(label);
  });

  it("rejects a ZIP without label.json or config.json", () => {
    expect(() => unpackLabel(zipSync({ "readme.txt": strToU8("hi") }))).toThrow(/label\.json\/config\.json/);
  });
});

describe("imported fonts in the containers", () => {
  const fixture = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(`tests/fixtures/fonts/${name}`)) });
  const svnPoppins = () => readImportedFont([fixture("SVN-Poppins-Regular.ttf"), fixture("SVN-Poppins-Bold.ttf")]);

  it("a master round-trips an imported font's id, family and face bytes", async () => {
    const { id, font } = await svnPoppins();
    const { assets } = unpackMaster(packMaster(lolevV3(), { fonts: { [id]: font } }));
    expect(Object.keys(assets.fonts!)).toEqual([id]);
    expect(assets.fonts![id]).toEqual(font);
    expect(assets.fonts![id].family).toBe("SVN-Poppins");
  });

  it("a label round-trips an imported font's id, family and face bytes", async () => {
    const { id, font } = await svnPoppins();
    const label: LabelFile = { formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} };
    const { assets } = unpackLabel(packLabel(label, { fonts: { [id]: font } }));
    expect(assets.fonts).toEqual({ [id]: font });
  });

  it("a file with no fonts/ unpacks with no fonts key", () => {
    const { assets } = unpackMaster(packMaster(lolevV3(), { texture: { name: "rock.png", bytes: png(1) } }));
    expect(assets).toEqual({ texture: { name: "rock.png", bytes: png(1) } });
  });
});

describe("masterNameFromFile", () => {
  it("takes the basename, without directories or extension", () => {
    expect(masterNameFromFile("/Users/ted/Masters/Lolev Winter.master")).toBe("Lolev Winter");
    expect(masterNameFromFile("C:\\Masters\\Lolev Winter.master")).toBe("Lolev Winter");
    expect(masterNameFromFile("lolev-winter.master")).toBe("lolev-winter");
  });

  it("is empty when there is no usable name — the caller keeps the one it had", () => {
    expect(masterNameFromFile("")).toBe("");
    expect(masterNameFromFile("/Users/ted/Masters/")).toBe("");
  });
});

it("ignores Finder metadata and rejects oversized entries before inflation (#288, #304)", () => {
  const bytes = zipSync({
    "master.json": strToU8(serializeMaster(lolevV3())),
    "texture/.DS_Store": new Uint8Array([1]),
    "texture/._rock.png": new Uint8Array([2]),
    "texture/rock.png": png(3),
  });
  expect(unpackMaster(bytes).assets.texture).toEqual({ name: "rock.png", bytes: png(3) });
  // Forge the advertised size, without allocating a bomb.
  forgeSizes(bytes, 129 * 1024 * 1024);
  expect(() => unpackMaster(bytes)).toThrow(/Archive is too large/);
});

/** Rewrites the uncompressed size of the FIRST entry in both the local header
 *  and the central directory, as a hostile archive would. */
function forgeSizes(bytes: Uint8Array, size: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(22, size, true); // the first local header sits at offset 0
  for (let i = 0; i <= bytes.length - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) { view.setUint32(i + 24, size, true); return; }
  }
}

// The declared size is only a claim: an entry that inflates past it is
// refused, not silently truncated after inflating all of it (#288).
it("rejects an entry that inflates past its declared size", () => {
  const bytes = zipSync({ "texture/rock.png": [new Uint8Array(200_000), { level: 9 }] });
  forgeSizes(bytes, 10);
  expect(() => unpackLabel(bytes)).toThrow(/Archive is too large/);
});

// packAssets enforces the open-time limits, so Save can't write a file the
// app then refuses to reopen.
it("refuses to pack an asset over the per-file limit", () => {
  const big = { name: "huge.png", bytes: new Uint8Array(128 * 1024 * 1024 + 1) };
  expect(() => packMaster(lolevV3(), { texture: big })).toThrow(/Archive is too large: "texture\/huge.png"/);
});

it("round-trips a legitimate dot-prefixed asset name", () => {
  const bytes = packMaster(lolevV3(), { texture: { name: ".texture.png", bytes: new Uint8Array([1, 2]) } });
  expect(unpackMaster(bytes).assets.texture?.name).toBe(".texture.png");
});

describe("parseLabel rejects malformed untrusted fields (#392)", () => {
  const base = { formatVersion: 3, masterId: "lolev" };
  it("rejects a value that is neither a string nor text lines", () => {
    expect(() => parseLabel({ ...base, values: { name: 42 } })).toThrow(/value/);
    expect(() => parseLabel({ ...base, values: { name: [{ text: 1 }] } })).toThrow(/value/);
  });
  it("rejects an override with non-numeric geometry or a malformed added layer", () => {
    expect(() => parseLabel({ ...base, overrides: { name: { x: "12" } } })).toThrow(/x/);
    expect(() => parseLabel({ ...base, overrides: { name: { size: Infinity } } })).toThrow(/size/);
    expect(() => parseLabel({ ...base, overrides: { name: [] } })).toThrow(/override/);
    expect(() => parseLabel({ ...base, overrides: { name: { y: { below: "upc", gap: "2" } } } })).toThrow(/invalid y/);
    expect(parseLabel({ ...base, overrides: { name: { y: { below: "upc", gap: 2 } } } })).toHaveProperty("overrides");
    expect(() => parseLabel({ ...base, overrides: { extra: { kind: "text", name: "Extra" } } })).toThrow();
  });
  it("keeps null deletions and filters enabledVariants to strings", () => {
    const l = parseLabel({ ...base, enabledVariants: ["a", 3, null], overrides: { name: { h: null } } });
    expect(l).toMatchObject({ enabledVariants: ["a"], overrides: { name: { h: null } } });
  });
});

// A label-only layer's cleared optional fields are saved as null
// (setLabelOverride's "unset" spelling); the file must still open (#392).
it("parseLabel accepts an added layer whose optional fields were cleared to null (#392)", () => {
  const stamp = { ...structuredClone(lolevV3().layers.find((l) => l.id === "name")!), id: "stamp", name: "Stamp" };
  const overrides = { stamp: { ...stamp, title: null, choices: null, fontFamily: null, width: null } };
  expect(() => parseLabel({ formatVersion: 3, masterId: "lolev", overrides })).not.toThrow();
  expect(() => parseLabel({ formatVersion: 3, masterId: "lolev", overrides: { stamp: { ...stamp, id: "other" } } }))
    .toThrow(/id/);
});

describe("parseLabel checks the colours and text a value or override carries", () => {
  const base = { formatVersion: 3, masterId: "lolev" };
  const run = (over: Record<string, unknown>) => ({ text: "Hazy", fill: "#F3CD80", layer: "metallic", ...over });
  it("widens a 3-digit hex so the PDF prints the colour the canvas shows", () => {
    const l = parseLabel({ ...base, values: { name: [run({ fill: "#fff" })] },
      overrides: { name: { style: { fill: "#0a0", stroke: "#123" } } } }) as LabelFile;
    expect((l.values.name as { fill: string }[])[0].fill).toBe("#ffffff");
    expect(l.overrides!.name).toMatchObject({ style: { fill: "#00aa00", stroke: "#112233" } });
  });
  it("keeps a 6-digit hex and \"none\" exactly as saved", () => {
    const l = parseLabel({ ...base, values: { name: [run({ fill: "none" })] },
      overrides: { name: { style: { stroke: "#ABCDEF" } } } }) as LabelFile;
    expect((l.values.name as { fill: string }[])[0].fill).toBe("none");
    expect(l.overrides!.name).toMatchObject({ style: { stroke: "#ABCDEF" } });
  });
  it("rejects a named colour, a run without a fill, and an unknown ink plate", () => {
    expect(() => parseLabel({ ...base, values: { name: [run({ fill: "gold" })] } })).toThrow(/value for "name".*fill "gold"/);
    expect(() => parseLabel({ ...base, values: { name: [{ text: "x", layer: "metallic" }] } })).toThrow(/missing fill/);
    expect(() => parseLabel({ ...base, values: { name: [run({ layer: "silver" })] } })).toThrow(/layer "silver"/);
    expect(() => parseLabel({ ...base, overrides: { name: { style: { fill: "gold" } } } })).toThrow(/override "name".*fill "gold"/);
    expect(() => parseLabel({ ...base, overrides: { name: { style: { layer: "silver" } } } })).toThrow(/layer "silver"/);
  });
  it("rejects override lines whose text is not a string", () => {
    expect(() => parseLabel({ ...base, overrides: { name: { lines: [run({ text: 5 })] } } })).toThrow(/override "name"/);
  });
  it("drops a bad benched value rather than refusing the whole file", () => {
    const l = parseLabel({ ...base, dormant: { values: { x: {}, y: [run({ fill: "gold" })], ok: "kept" }, variants: [] } }) as LabelFile;
    expect(l.dormant!.values).toEqual({ ok: "kept" });
  });
});
