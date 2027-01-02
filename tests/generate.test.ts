// generate.test.ts — headless CLI: argv, value coercion, inspect, and
// master+values builds. Calls generate-lib directly; Poppler independently
// reads the printed text in the legacy custom-layer regression.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { initializeCanvas, readPsd } from "ag-psd";
import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import {
  parseGenerateArgs, coerceValues, parseJobs, inspectMaster, assertVariants, buildLabel,
  runGenerate, checkOverrides, parseCsvJobs,
} from "../scripts/generate-lib";
import { PNG } from "pngjs";
import { defaultConfig } from "../src/defaults";
import { packLabel, packMaster } from "../src/model/files";
import type { ImportedFontId } from "../src/fontCatalog";
import { readImportedFont } from "../src/fontImport";
import type { LabelAssets } from "../src/labelfile";
import { lolevMaster } from "./fixtures/lolevMaster";
import { contentStreamText, lolevAssets } from "./fixtures";

/** A tiny solid-white PNG, enough to embed and tint. */
const whitePng = (): Uint8Array => {
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(255);
  return new Uint8Array(PNG.sync.write(png));
};
const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

describe("parseGenerateArgs", () => {
  it("new form: positional master + values + out", () => {
    expect(parseGenerateArgs(["beer.master", "v.json", "out"])).toEqual({
      mode: "generate", masterPath: "beer.master", source: { kind: "values", path: "v.json" },
      outDir: "out", variants: [], assets: {}, set: {}, format: "all", twoFile: false,
    });
  });

  it("new form accepts --two-file", () => {
    expect(parseGenerateArgs([
      "--master", "beer.master", "--values", "-", "--out", "out",
      "--variant", "collab", "--asset", "collabLeft=./a.svg", "--format", "pdf", "--two-file",
    ])).toMatchObject({
      mode: "generate", source: { kind: "values", path: "-" }, variants: ["collab"],
      assets: { collabLeft: "./a.svg" }, format: "pdf", twoFile: true,
    });
  });

  it("inspect", () => {
    expect(parseGenerateArgs(["beer.master", "--inspect"])).toEqual({
      mode: "inspect", masterPath: "beer.master",
    });
  });

  it("shipped master: --out alone is generate mode", () => {
    expect(parseGenerateArgs(["--out", "out"])).toMatchObject({
      mode: "generate", outDir: "out",
    });
  });

  it("new form without a master: values + out, and stdin + out (#105)", () => {
    expect(parseGenerateArgs(["v.json", "out"])).toEqual({
      mode: "generate", source: { kind: "values", path: "v.json" },
      outDir: "out", variants: [], assets: {}, set: {}, format: "all", twoFile: false,
    });
    expect(parseGenerateArgs(["-", "out"])).toMatchObject({
      mode: "generate", source: { kind: "values", path: "-" }, outDir: "out",
    });
    expect(parseGenerateArgs(["out"])).toMatchObject({ mode: "generate", outDir: "out" });
  });

  it("legacy positional accepts --two-file", () => {
    expect(parseGenerateArgs(["--master", "m.master", "none", "none", "out", "cfg.json", "--collab-left=a.svg", "--two-file"]))
      .toMatchObject({ mode: "legacy", masterPath: "m.master", texturePath: "none", maskPath: "none",
        outDir: "out", configPath: "cfg.json", collabLeft: "a.svg", twoFile: true });
  });

  // The legacy form fills the old Lolev layer ids (background, mask, the
  // collab slots), which the shipped Starter master partly lacks.
  it("legacy positional needs --master", () => {
    expect(() => parseGenerateArgs(["none", "none", "out"]))
      .toThrow(/texture\/mask\/config form needs --master <file>/);
    expect(() => parseGenerateArgs(["tex.png", "mask.png", "out", "cfg.json", "--collab-left=a.svg"]))
      .toThrow(/needs --master/);
  });

  it("--two-file is unavailable with --inspect", () => {
    expect(() => parseGenerateArgs(["--inspect", "--two-file"])).toThrow(/usage/i);
  });

  it("unknown flag throws USAGE", () => {
    expect(() => parseGenerateArgs(["beer.master", "v.json", "out", "--bogus"]))
      .toThrow(/usage/i);
  });

  it("--label and --values together throw", () => {
    expect(() => parseGenerateArgs(["--master", "m.master", "--label", "a.label",
      "--values", "v.json", "--out", "out"])).toThrow(/--label/);
  });

  it("equals-form stdin and empty flags", () => {
    expect(parseGenerateArgs(["--values=-", "--out", "out"])).toMatchObject({
      mode: "generate", source: { kind: "values", path: "-" },
    });
    expect(() => parseGenerateArgs(["--out="])).toThrow(/needs a value/i);
  });

  it("new-form --collab-left is rejected", () => {
    expect(() => parseGenerateArgs(["--out", "out", "--collab-left=a.svg"]))
      .toThrow(/--asset collabLeft/i);
  });
});

describe("export presets", () => {
  it.each([
    ["print", "pdf", false],
    ["print-plates", "pdf", true],
    ["psd", "psd", false],
    ["all", "all", false],
  ])("%s chooses formats and plate mode", (preset, format, twoFile) => {
    expect(parseGenerateArgs(["--out", "out", "--preset", String(preset)]))
      .toMatchObject({ mode: "generate", format, twoFile });
  });

  it.each([
    ["--preset", "print", "--format", "pdf"],
    ["--preset", "print", "--two-file"],
    ["--preset", "missing"],
    ["--preset", "constructor"],
    ["--preset", "print", "--preset", "psd"],
    ["--input-format", "tsv"],
    ["--input-format", "csv"],
    ["--label", "run.label", "--input-format", "csv"],
    ["--inspect", "--preset", "print"],
  ])("rejects ambiguous or invalid settings: %j", (...flags) => {
    expect(() => parseGenerateArgs(["--out", "out", ...flags])).toThrow();
  });
});

describe("spreadsheet CSV", () => {
  it("preserves quoted commas, escaped quotes, multiline cells, spaces, empties and string values", () => {
    expect(parseCsvJobs('\uFEFFname,description,barcode,abv\r\n"001","A, ""quoted""\r\nline",001234567890,05.00\r\nTwo, tail ,,'))
      .toEqual([
        { sourceRow: 2, values: { name: "001", description: 'A, "quoted"\r\nline', barcode: "001234567890", abv: "05.00" } },
        { sourceRow: 4, values: { name: "Two", description: " tail ", barcode: "", abv: "" } },
      ]);
  });

  it("ignores empty physical lines without losing physical row numbers", () => {
    expect(parseCsvJobs('\nname\n\n"One\nTwo"\n\nThree\n')).toEqual([
      { sourceRow: 4, values: { name: "One\nTwo" } },
      { sourceRow: 7, values: { name: "Three" } },
    ]);
  });

  it.each([
    ["name,name\nA,B", /duplicate.*name/],
    ["name,\nA,B", /empty header/],
    [" name\nA", /whitespace/],
    ["name,abv\nA", /row 2: expected 2 fields, got 1/],
    ["name\nA,B", /row 2: expected 1 fields, got 2/],
    ['name\n"open', /row 2.*unterminated/],
    ['name\nbad"quote', /row 2.*unexpected quote/],
    ['name\n"closed"tail', /row 2.*unexpected text/],
    ["", /no header/],
    ["name\n", /no jobs/],
  ])("rejects malformed spreadsheets with a remedy", (csv, error) => {
    expect(() => parseCsvJobs(csv)).toThrow(error);
  });
});

describe("parseJobs", () => {
  it("plain values object is one job", () => {
    expect(parseJobs({ name: "X" })).toEqual([{ values: { name: "X" } }]);
  });
  it("array is a batch", () => {
    expect(parseJobs([{ values: { name: "A" } }, { name: "B" }]))
      .toEqual([{ values: { name: "A" } }, { values: { name: "B" } }]);
  });
  it("empty array is an error", () => {
    expect(() => parseJobs([])).toThrow(/no jobs/i);
  });
  it("variants must be strings", () => {
    expect(() => parseJobs({ values: { name: "A" }, variants: "collab" }))
      .toThrow(/variants/i);
  });
});

describe("coerceValues", () => {
  const m = lolevMaster();
  it("plain name string becomes one styled line", () => {
    const r = coerceValues(m, { name: "Labradorite" }, []);
    expect(r.errors).toEqual({});
    expect(r.values.name).toEqual([
      expect.objectContaining({ text: "Labradorite" }),
    ]);
  });
  it("description markdown keeps header and white-ink lines", () => {
    const r = coerceValues(m, { description: "# HOPS\n_dry hopped_" }, []);
    expect(r.values.description).toEqual([
      expect.objectContaining({ text: "HOPS", header: true }),
      expect.objectContaining({ text: "dry hopped", layer: "white" }),
    ]);
  });
  it("abv number stringifies; barcode stays a string", () => {
    const r = coerceValues(m, { abv: 6.5, barcode: "850051366224" }, []);
    expect(r.values.abv).toEqual([expect.objectContaining({ text: "6.5" })]);
    expect(r.values.barcode).toBe("850051366224");
  });
  it("unknown layer id is an error, not dormant", () => {
    const r = coerceValues(m, { nam: "X" }, []);
    expect(r.errors.nam).toMatch(/unknown layer/i);
    expect(r.values).toEqual({});
  });
  it("collabLeft is unknown until the collab variant is enabled", () => {
    expect(coerceValues(m, { collabLeft: "a" }, []).errors.collabLeft).toMatch(/unknown/i);
    expect(coerceValues(m, { collabLeft: "a" }, ["collab"]).errors).toEqual({});
  });
  it("a text-line array without fill/layer is an error", () => {
    const r = coerceValues(m, { name: [{ text: "Hello" }] }, []);
    expect(r.errors.name).toMatch(/text/i);
  });
  it("text lines get the .label colour check: short hex widened, named colour refused", () => {
    const run = { text: "Hi", fill: "#fff", layer: "white" };
    expect(coerceValues(m, { name: [run] }, []).values.name).toEqual([{ ...run, fill: "#ffffff" }]);
    expect(coerceValues(m, { name: [{ ...run, fill: "gold" }] }, []).errors.name).toMatch(/fill "gold"/);
  });
});

describe("checkOverrides", () => {
  it("gives a job override's colours the .label check: short hex widened in place, named colour refused", () => {
    const layers = new Map(lolevMaster().layers.map((l) => [l.id, l]));
    const overrides = { name: { style: { fill: "#fff", stroke: "#000" } } } as never;
    expect(checkOverrides(layers, overrides)).toEqual([]);
    expect((overrides as Record<string, { style: object }>).name.style).toEqual({ fill: "#ffffff", stroke: "#000000" });
    expect(checkOverrides(layers, { name: { style: { fill: "gold" } } } as never).join())
      .toMatch(/override name style has fill "gold"/);
  });
  // A guide attachment switches between its string and object forms, and a
  // line between built-in and custom: the type walk must not compare inside.
  it("accepts a guide override in either form and still refuses a malformed one", () => {
    const withGuide = (guideX: unknown) => new Map(lolevMaster().layers.map((l) => [l.id, l.id === "abv" ? { ...l, guideX } as typeof l : l]));
    const layers = withGuide("left");
    expect(checkOverrides(layers, { abv: { guideX: { line: "left", edge: "left" } } } as never)).toEqual([]);
    const objectGuide = withGuide({ line: "left", edge: "left" });
    expect(checkOverrides(objectGuide, { abv: { guideX: "none" } } as never)).toEqual([]);
    expect(checkOverrides(objectGuide, { abv: { guideX: { line: { id: 3, point: 40 }, edge: "left" } } } as never)).toEqual([]);
    expect(checkOverrides(layers, { abv: { guideX: { line: "middle", edge: "left" } } } as never).join())
      .toMatch(/guideX/);
    expect(checkOverrides(layers, { abv: { y: "big" } } as never).join()).toMatch(/abv/);
    expect(checkOverrides(layers, { abv: { binding: { to: 3 } } } as never).join()).toMatch(/abv/);
  });
});

describe("inspectMaster", () => {
  it("lists Lolev fill layers and the collab additions", () => {
    const r = inspectMaster(lolevMaster());
    expect(r.id).toBe("lolev");
    expect(r.layers.map((l) => l.id)).toContain("name");
    expect(r.layers.find((l) => l.id === "abv")?.input).toBe("number");
    expect(r.layers.find((l) => l.id === "collabLeft")).toMatchObject({
      kind: "image", variant: "collab",
    });
  });

  it("assertVariants throws on typos", () => {
    expect(() => assertVariants(lolevMaster(), ["collab", "nope"]))
      .toThrow(/nope/);
  });
});

const assetRoot = join(import.meta.dirname, "..", "src", "assets");
const labradorite = () => coerceValues(
  lolevMaster(), { name: "Labradorite", barcode: "850051366224" }, [],
).values;

describe("buildLabel", () => {
  it("writes one print PDF by default", async () => {
    const result = await buildLabel({
      master: lolevMaster(),
      masterAssets: lolevAssets(),
      values: labradorite(),
      enabledVariants: [],
      extraImages: {},
      format: "pdf",
      assetRoot,
    });
    expect(result.basename).toBe("labradorite");
    expect(result.files.map((f) => f.name)).toEqual(["labradorite.pdf"]);
    expect((await PDFDocument.load(result.files[0].bytes)).getTitle()).toBe("Labradorite label");
  });

  it("two-file build keeps the art and mask pair", async () => {
    const result = await buildLabel({
      master: lolevMaster(),
      masterAssets: lolevAssets(),
      values: labradorite(),
      enabledVariants: [],
      extraImages: {},
      format: "pdf",
      twoFile: true,
      assetRoot,
    });
    expect(result.files.map((f) => f.name)).toEqual(["labradorite.pdf", "labradorite-mask.pdf"]);
    expect((await PDFDocument.load(result.files[0].bytes)).getTitle()).toBe("Labradorite label art");
  });

  it("invalid UPC fails loudly", async () => {
    await expect(buildLabel({
      master: lolevMaster(),
      masterAssets: lolevAssets(),
      values: coerceValues(lolevMaster(), { name: "X", barcode: "123" }, []).values,
      enabledVariants: [],
      extraImages: {},
      format: "pdf",
      assetRoot,
    })).rejects.toThrow(/barcode/i);
  });
});

const lolevFile = new Uint8Array(readFileSync(join(import.meta.dirname, "..", "masters", "lolev.master")));

/** A virtual filesystem holding /lolev.master (the real masters/ file).
 *  `runLolev` runs the CLI on it, for the cases written against the Lolev
 *  layers; `run` passes argv through as typed (no --master: Starter). */
function memIo() {
  const files = new Map<string, Uint8Array>([["/lolev.master", lolevFile]]);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const text = (p: string) => {
    const b = files.get(p);
    if (!b) throw new Error(`ENOENT ${p}`);
    return new TextDecoder().decode(b);
  };
  return {
    files, stdout, stderr,
    runLolev: (argv: string[], stdin?: string) => run(["--master", "/lolev.master", ...argv], stdin),
    run,
  };
  function run(argv: string[], stdin?: string) {
    return runGenerate({
      argv, cwd: "/", readStdin: () => stdin ?? "",
      readFile: (p) => {
        const b = files.get(p);
        if (!b) throw new Error(`ENOENT ${p}`);
        return b;
      },
      readFileText: text,
      writeFile: (p, b) => { files.set(p, b); },
      exists: (p) => files.has(p),
      mkdir: () => {},
      stdout: (s) => stdout.push(s),
      stderr: (s) => stderr.push(s),
      assetRoot,
    });
  }
}

describe("runGenerate", () => {
  it("inspect prints layer ids as JSON", async () => {
    const io = memIo();
    expect(await io.runLolev(["--inspect"])).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({ id: "lolev" });
    expect(JSON.parse(io.stdout.join("")).layers.map((l: { id: string }) => l.id)).toContain("name");
  });

  // The print PDF carries the white ink; an older --two-file run's mask left
  // in the out dir would reach the printer as a second plate.
  it("warns about an older --two-file mask beside the print PDF, and leaves it", async () => {
    const io = memIo();
    io.files.set("/v.json", new TextEncoder().encode(JSON.stringify({ name: "Labradorite", barcode: "850051366224" })));
    const old = new Uint8Array([1]);
    io.files.set("/out/labradorite-mask.pdf", old);
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf"])).toBe(0);
    expect(io.stderr.join("")).toContain(
      "/out/labradorite-mask.pdf is from an older --two-file run; labradorite.pdf already includes the white ink, so don't send both.");
    expect(io.files.get("/out/labradorite-mask.pdf")).toBe(old);
  });

  it("does not warn about the mask a --two-file run writes itself", async () => {
    const io = memIo();
    io.files.set("/v.json", new TextEncoder().encode(JSON.stringify({ name: "Labradorite", barcode: "850051366224" })));
    io.files.set("/out/labradorite-mask.pdf", new Uint8Array([1]));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf", "--two-file"])).toBe(0);
    expect(io.stderr.join("")).not.toContain("older --two-file run");
  });

  it("generate writes one print PDF by default", async () => {
    const io = memIo();
    io.files.set("/v.json", new TextEncoder().encode(JSON.stringify({
      name: "Labradorite", barcode: "850051366224",
    })));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf"])).toBe(0);
    expect(io.files.has("/out/labradorite.pdf")).toBe(true);
    expect(io.files.has("/out/labradorite-mask.pdf")).toBe(false);
  });

  it("--two-file generates the old PDF pair", async () => {
    const io = memIo();
    io.files.set("/v.json", json({ name: "Labradorite", barcode: "850051366224" }));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf", "--two-file"])).toBe(0);
    expect(io.files.has("/out/labradorite.pdf")).toBe(true);
    expect(io.files.has("/out/labradorite-mask.pdf")).toBe(true);
  });

  it("unknown variant returns 1", async () => {
    const io = memIo();
    expect(await io.runLolev(["--variant", "nope", "--out", "/out"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/nope/);
  });

  it("legacy none none out writes a print PDF and PSD pair", async () => {
    const io = memIo();
    expect(await io.runLolev(["none", "none", "/out"])).toBe(0);
    expect(io.files.has("/out/label.pdf")).toBe(true);
    expect(io.files.has("/out/label-mask.pdf")).toBe(false);
    expect(io.files.has("/out/label.psd")).toBe(true);
    expect(io.files.has("/out/label-mask.psd")).toBe(true);
  });

  it("legacy without --master exits 2 with the usage", async () => {
    const io = memIo();
    expect(await io.run(["none", "none", "/out"])).toBe(2);
    expect(io.stderr.join("")).toMatch(/needs --master <file>[\s\S]*usage:/);
    expect([...io.files.keys()]).toEqual(["/lolev.master"]);
  });

  it("legacy --two-file writes the old PDF pair", async () => {
    const io = memIo();
    expect(await io.runLolev(["none", "none", "/out", "--two-file"])).toBe(0);
    expect(io.files.has("/out/label.pdf")).toBe(true);
    expect(io.files.has("/out/label-mask.pdf")).toBe(true);
  });

  it("reads values from stdin when --values=-", async () => {
    const io = memIo();
    expect(await io.runLolev(
      ["--values=-", "--out", "/out", "--format", "pdf"],
      JSON.stringify({ name: "Labradorite", barcode: "850051366224" }),
    )).toBe(0);
    expect(io.files.has("/out/labradorite.pdf")).toBe(true);
  });

  it("reads a CSV batch directly and writes only the preset's PDF plates", async () => {
    const io = memIo();
    io.files.set("/batch.CSV", new TextEncoder().encode('name,description\n001,"A, ""quoted""\nline"\n002,Second\n'));
    expect(await io.runLolev(["/batch.CSV", "/out", "--preset", "print-plates"])).toBe(0);
    expect([...io.files.keys()].filter((path) => path.startsWith("/out/")).sort()).toEqual([
      "/out/001-mask.pdf", "/out/001.pdf", "/out/002-mask.pdf", "/out/002.pdf",
    ]);
  });

  it("supports explicit CSV stdin and --set overlays without JSON coercion", async () => {
    const io = memIo();
    expect(await io.runLolev([
      "--values", "-", "--input-format", "csv", "--out", "/out", "--preset", "print", "--set", "name=Overlay",
    ], "name,abv\n001,05.00")).toBe(0);
    expect(io.files.has("/out/overlay.pdf")).toBe(true);
    expect(io.files.has("/out/overlay-mask.pdf")).toBe(false);
  });

  it("reports physical CSV rows, duplicate owners and remedies without writing any output", async () => {
    const io = memIo();
    io.files.set("/batch.csv", new TextEncoder().encode('name,barcode,description\nSame,123,"two\nlines"\nSame,bad,Next'));
    expect(await io.runLolev(["/batch.csv", "/out", "--preset", "print", "--check"])).toBe(1);
    const error = io.stderr.join("");
    expect(error).toContain("job 1 (CSV row 2): barcode:");
    expect(error).toContain("job 2 (CSV row 4): barcode:");
    expect(error).toContain('duplicate output file "same.pdf" (already claimed by job 1 (CSV row 2))');
    expect(error).toContain("Remedy: Give each job a distinct name/title");
    expect([...io.files.keys()].filter((path) => path.startsWith("/out/"))).toEqual([]);
  });

  it("rejects malformed later CSV records before writing earlier jobs", async () => {
    const io = memIo();
    io.files.set("/batch.csv", new TextEncoder().encode('name,abv\nGood,5\n"Broken'));
    expect(await io.runLolev(["/batch.csv", "/out", "--preset", "print"])).toBe(1);
    expect(io.stderr.join("")).toContain("CSV row 3");
    expect([...io.files.keys()].filter((path) => path.startsWith("/out/"))).toEqual([]);
  });

  it("accepts explicit JSON in a CSV-named file", async () => {
    const io = memIo();
    io.files.set("/values.csv", json({ name: "JSON" }));
    expect(await io.runLolev(["/values.csv", "/out", "--input-format", "json", "--preset", "print"])).toBe(0);
    expect(io.files.has("/out/json.pdf")).toBe(true);
  });

  it("unknown --asset layer returns 1", async () => {
    const io = memIo();
    expect(await io.runLolev(["--asset", "nope=./a.svg", "--out", "/out"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/nope/);
  });

  it("rejects an asset targeting text before it can change the batch's output names", async () => {
    const io = memIo();
    io.files.set("/logo.png", whitePng());
    io.files.set("/jobs.json", json([{ name: "One" }, { name: "Two" }]));
    expect(await io.runLolev(["/jobs.json", "/out", "--asset", "name=/logo.png"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/name: expected an image layer/);
    expect(io.files.size).toBe(3);
  });

  it("--check rejects missing image references unless an attached file replaces them", async () => {
    const io = memIo();
    const args = ["--variant", "collab", "--set", "collabLeft=missing", "--check"];
    expect(await io.runLolev(args)).toBe(1);
    expect(io.stderr.join("")).toContain('collabLeft: missing image asset "missing"');
    io.files.set("/logo.png", whitePng());
    expect(await io.runLolev([...args, "--asset", "collabLeft=/logo.png"])).toBe(0);
  });

  it("does not silently export an empty background for a vector file", async () => {
    const io = memIo();
    io.files.set("/a.svg", new TextEncoder().encode('<svg viewBox="0 0 10 10"/>'));
    expect(await io.runLolev(["--asset", "background=/a.svg", "--out", "/out"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/background must be a PNG or JPEG/);
  });

  it("rejects a .label aimed at a different master", async () => {
    const io = memIo();
    io.files.set("/x.label", packLabel({
      formatVersion: 3, masterId: "other", enabledVariants: [], values: {},
    }, {}));
    expect(await io.runLolev(["--label", "/x.label", "--out", "/out"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/masterId/);
  });

  it("usage errors exit 2 with the usage text", async () => {
    const io = memIo();
    expect(await io.run(["--bogus"])).toBe(2);
    expect(io.stderr.join("")).toMatch(/usage/i);
  });

  it("--set overlays every job's values", async () => {
    const io = memIo();
    io.files.set("/v.json", json([{ name: "A" }, { name: "B", abv: "5" }]));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf",
      "--set", "name=Forced"])).toBe(1);
    // Both jobs collapse onto the same forced name: the overlay applied to each.
    expect(io.stderr.join("")).toMatch(/duplicate output file "forced\.pdf"/);
  });

  it("--label builds from the saved values and its embedded page art", async () => {
    const io = memIo();
    const lab = lolevMaster();
    const values = coerceValues(lab, { name: "Saved Name", barcode: "850051366224" }, []).values;
    io.files.set("/x.label", packLabel({
      formatVersion: 3, masterId: lab.id, enabledVariants: [], values,
    }, { texture: { name: "t.png", bytes: whitePng() } }));
    expect(await io.runLolev(["--label", "/x.label", "--out", "/out", "--format", "pdf"])).toBe(0);
    const pdf = await PDFDocument.load(io.files.get("/out/saved-name.pdf")!);
    const texture = pdf.context.enumerateIndirectObjects().map(([, obj]) => obj).find((obj) =>
      obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
        && obj.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB")) as PDFRawStream;
    expect([...decodePDFRawStream(texture).decode()]).toEqual(Array(12).fill(255));
  });

  it("distinguishes generated output from an approved reprint when using --label", async () => {
    const io = memIo();
    const master = lolevMaster();
    io.files.set("/proof.label", packLabel({
      formatVersion: 3, masterId: master.id, enabledVariants: [],
      values: coerceValues(master, { name: "Approved" }, []).values,
      approval: { artwork: "d".repeat(64), approvedAt: 1700000000000, dpi: 600, bleedIn: 0.0635, cmyk: false, pair: false },
    }, {}));
    expect(await io.runLolev(["--label", "/proof.label", "--out", "/out", "--format", "pdf"])).toBe(0);
    expect(io.stderr.join("")).toMatch(/not an approved reprint.*proof PDFs/);
  });

  it("--variant collab applies on top of a .label that saved no variants", async () => {
    const io = memIo();
    const lab = lolevMaster();
    const values = coerceValues(lab, { name: "Collab Label", barcode: "850051366224" }, []).values;
    io.files.set("/x.label", packLabel({
      formatVersion: 3, masterId: lab.id, enabledVariants: [], values,
    }, {}));
    io.files.set("/left.png", whitePng());
    expect(await io.runLolev([
      "--label", "/x.label", "--out", "/out", "--format", "pdf",
      "--variant", "collab", "--asset", "collabLeft=/left.png",
    ])).toBe(0);
    const pdf = await PDFDocument.load(io.files.get("/out/collab-label.pdf")!);
    const logo = pdf.context.enumerateIndirectObjects().map(([, obj]) => obj).find((obj) =>
      obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
        && obj.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB")) as PDFRawStream;
    expect([...decodePDFRawStream(logo).decode()]).toEqual(Array(12).fill(255));
  });

  it("prints a saved mask layer only in White Ink and rejects a non-PNG replacement before export", async () => {
    const io = memIo();
    const mask = {
      id: "cut", name: "Cut", kind: "image", role: "printMask", enabled: true, asset: "",
      x: 72, y: 36, anchor: "left", w: 42, style: { fill: "#000000", layer: "white" },
    } as const;
    const shape = new PNG({ width: 2, height: 1 });
    shape.data.set([255, 0, 0, 255, 0, 0, 0, 0]);
    io.files.set("/cut.label", packLabel({
      formatVersion: 3, masterId: lolevMaster().id, enabledVariants: [],
      values: { cut: "shape" }, overrides: { cut: mask },
    }, { customImages: { shape: { name: "cut.png", bytes: PNG.sync.write(shape) } } }));
    const args = ["--label", "/cut.label"];
    expect(await io.runLolev([...args, "--out", "/out", "--format", "pdf"])).toBe(0);
    const [, bytes] = [...io.files].find(([path]) => path.startsWith("/out/"))!;
    const [art, ink] = (await contentStreamText(bytes)).split("/OC /OCW BDC");
    expect(art).not.toContain("42 0 0 21 0 0 cm");
    expect(ink).toContain("42 0 0 21 0 0 cm");
    io.files.set("/shape.svg", new TextEncoder().encode('<svg viewBox="0 0 1 1"><path d="M0 0H1V1Z"/></svg>'));
    expect(await io.runLolev([...args, "--asset", "cut=/shape.svg", "--check"])).toBe(1);
    expect(io.stderr.join("")).toContain("use a transparent PNG");
  });

  it("new-form --asset background= and mask= feed the print PDF", async () => {
    const io = memIo();
    io.files.set("/tex.png", whitePng());
    const mask = new PNG({ width: 2, height: 2 });
    for (let i = 0; i < mask.data.length; i += 4) mask.data.set([0, 0, 255, 255], i);
    io.files.set("/mask.png", PNG.sync.write(mask));
    io.files.set("/v.json", json({ name: "Art", barcode: "850051366224" }));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf",
      "--asset", "background=/tex.png", "--asset", "mask=/mask.png"])).toBe(0);
    const doc = await PDFDocument.load(io.files.get("/out/art.pdf")!);
    const images = doc.context.enumerateIndirectObjects().flatMap(([, obj]) =>
      obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [obj] : []);
    const texture = images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB"))!;
    expect([...decodePDFRawStream(texture).decode()]).toEqual(Array(12).fill(255));
    const ink = images.find((image) => {
      const space = doc.context.lookup(image.dict.get(PDFName.of("ColorSpace")));
      return space instanceof PDFArray && space.lookup(0, PDFName) === PDFName.of("Separation")
        && space.lookup(1, PDFName).decodeText() === "White Ink";
    })!;
    expect([...decodePDFRawStream(ink).decode()]).toEqual([255, 255, 255, 255]);
  });

  it("page art aimed at a master with no such role layer is an error, not a no-op", async () => {
    const io = memIo();
    const m = lolevMaster();
    const noRole = { ...m, id: "norole", layers: m.layers.filter((l) => l.kind !== "image" || !l.role) };
    io.files.set("/norole.master", packMaster(noRole, lolevAssets()));
    io.files.set("/tex.png", whitePng());
    expect(await io.run(["/norole.master", "--out", "/out", "--asset", "background=/tex.png"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/no background layer/);
  });

  it("a bad image in job 2 leaves nothing of job 1 on disk", async () => {
    const io = memIo();
    io.files.set("/v.json", json([
      { values: { name: "First", barcode: "850051366224" } },
      { values: { name: "Second" }, files: { collabLeft: "/missing.png" }, variants: ["collab"] },
    ]));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/missing\.png/);
    expect([...io.files.keys()].filter((k) => k.startsWith("/out/"))).toEqual([]);
  });

  it("a mistyped override names the layer and field", async () => {
    const io = memIo();
    io.files.set("/v.json", json({ values: { name: "X" }, overrides: { name: { size: "big" } } }));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/name\.size: expected number, got string/);
  });

  it("legacy config.json plus --collab-left names the output after the config", async () => {
    const io = memIo();
    io.files.set("/cfg.json", json({ version: 1, ...defaultConfig(), beerName: "Old Way" }));
    io.files.set("/left.png", whitePng());
    expect(await io.runLolev(["none", "none", "/out", "/cfg.json", "--collab-left=/left.png"])).toBe(0);
    expect(io.files.has("/out/old-way.pdf")).toBe(true);
  });

  it("--check validates every job, prints problems, writes nothing", async () => {
    const io = memIo();
    io.files.set("/ok.json", json([{ name: "A", barcode: "850051366224" }, { name: "B" }]));
    expect(await io.runLolev(["--values", "/ok.json", "--out", "/out", "--check", "--two-file"])).toBe(0);
    expect([...io.files.keys()]).toEqual(["/lolev.master", "/ok.json"]);
    expect(io.stdout.join("")).toMatch(/2 jobs? OK/);

    io.files.set("/bad.json", json([{ name: "A", barcode: "123" }, { nope: "x" }]));
    expect(await io.runLolev(["--values", "/bad.json", "--out", "/out", "--check"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/barcode/i);
    expect(io.stderr.join("")).toMatch(/nope/);
    expect([...io.files.keys()]).toEqual(["/lolev.master", "/ok.json", "/bad.json"]);
  });

  it("--format all writes one print PDF and the PSD pair", async () => {
    const io = memIo();
    io.files.set("/v.json", json({ name: "All", barcode: "850051366224" }));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "all"])).toBe(0);
    expect([...io.files.keys()].filter((p) => p.startsWith("/out/")).sort()).toEqual([
      "/out/all-mask.psd", "/out/all.pdf", "/out/all.psd",
    ]);
  });

  it("--check needs no output directory", async () => {
    expect(parseGenerateArgs(["beer.master", "v.json", "--check"])).toMatchObject({
      mode: "generate", check: true, source: { kind: "values", path: "v.json" },
    });
    expect(parseGenerateArgs(["--check"])).toMatchObject({ mode: "generate", check: true });
    // Appending --check to a working command line checks it, out dir and all.
    expect(parseGenerateArgs(["v.json", "out", "--check"])).toMatchObject({
      mode: "generate", check: true, source: { kind: "values", path: "v.json" }, outDir: "out",
    });
    // With the source already named by flag, a lone positional can only be the out dir.
    expect(parseGenerateArgs(["--values", "v.json", "out", "--check"])).toMatchObject({
      check: true, source: { kind: "values", path: "v.json" }, outDir: "out",
    });
    expect(parseGenerateArgs(["--label", "a.label", "out", "--check"])).toMatchObject({
      check: true, source: { kind: "label", path: "a.label" }, outDir: "out",
    });
  });

  it("QR preflight counts encoded UTF-8 bytes, not characters (#849)", async () => {
    const io = memIo();
    io.files.set("/v.json", json({
      values: { name: "Unicode QR", qr: "🍺".repeat(400) },
      overrides: { qr: { ecLevel: "H" } },
    }));
    const args = ["/v.json", "/out", "--format", "pdf"];
    expect(await io.runLolev([...args, "--check"])).toBe(1);
    expect(io.stderr.join("")).toContain("qr: QR value is too long to encode (1600 bytes at error correction H)");
    io.stderr.length = 0;
    expect(await io.runLolev(args)).toBe(1);
    expect(io.stderr.join("")).toContain("qr: QR value is too long to encode (1600 bytes at error correction H)");
    expect([...io.files.keys()]).toEqual(["/lolev.master", "/v.json"]);
  });

  it.each([
    { scenario: "empty", qr: "", enabled: true, set: [] },
    { scenario: "disabled", qr: "x".repeat(1300), enabled: false, set: [] },
    { scenario: "replaced by --set", qr: "x".repeat(1300), enabled: true, set: ["--set", "qr=https://lolev.beer/"] },
  ])("QR preflight matches printing when the value is $scenario (#849)", async ({ qr, enabled, set }) => {
    const io = memIo();
    io.files.set("/v.json", json({
      values: { name: "QR Edge", qr },
      overrides: { qr: { ecLevel: "H", enabled } },
    }));
    const args = ["/v.json", "/out", "--format", "pdf", ...set];
    expect(await io.runLolev([...args, "--check"])).toBe(0);
    expect([...io.files.keys()]).toEqual(["/lolev.master", "/v.json"]);
    expect(await io.runLolev(args)).toBe(0);
    expect((await PDFDocument.load(io.files.get("/out/qr-edge.pdf")!)).getTitle()).toBe("QR Edge label");
  });

  it("QR capacity is checked after expanding references (#849)", async () => {
    const io = memIo();
    io.files.set("/v.json", json({
      values: { name: "x".repeat(650), qr: "{name}{name}" },
      overrides: { qr: { ecLevel: "H" } },
    }));
    expect(await io.runLolev(["/v.json", "--check"])).toBe(1);
    expect(io.stderr.join("")).toContain("qr: QR value is too long to encode (1300 bytes at error correction H)");
  });

  it("QR preflight collects other jobs' errors before building the batch (#849)", async () => {
    const io = memIo();
    io.files.set("/v.json", json([
      { values: { name: "First", qr: "x".repeat(1300) }, overrides: { qr: { ecLevel: "H" } } },
      { values: { name: "Second", barcode: "123" } },
    ]));
    expect(await io.runLolev(["/v.json", "/out", "--format", "pdf"])).toBe(1);
    expect(io.stderr.join("")).toContain("qr: QR value is too long to encode");
    expect(io.stderr.join("")).toMatch(/barcode:/);
    expect([...io.files.keys()]).toEqual(["/lolev.master", "/v.json"]);
  });

  it("--check reports characters the label font cannot print", async () => {
    const io = memIo();
    io.files.set("/v.json", json({ name: "Ale → 🍺" }));
    expect(await io.runLolev(["--values", "/v.json", "--check"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/name: .*U\+2192.*U\+1F37A/);
    expect(io.files.size).toBe(2); // /lolev.master and /v.json: nothing written
  });

  it("allows a batch whose old mask-derived names do not collide by default", async () => {
    const io = memIo();
    io.files.set("/v.json", new TextEncoder().encode(JSON.stringify([
      { name: "Night" }, { name: "Night Mask" },
    ])));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf"])).toBe(0);
  });

  it("rejects a two-file batch whose files would overwrite (night vs night-mask)", async () => {
    const io = memIo();
    io.files.set("/v.json", new TextEncoder().encode(JSON.stringify([
      { name: "Night" }, { name: "Night Mask" },
    ])));
    expect(await io.runLolev(["--values", "/v.json", "--out", "/out", "--format", "pdf", "--two-file"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/night-mask\.pdf/);
  });
});

describe("buildLabel explicit default font (#90)", () => {
  const build = (overrides?: Record<string, { fontFamily: "poppins" }>) => buildLabel({
    master: lolevMaster(),
    masterAssets: lolevAssets(),
    values: labradorite(),
    enabledVariants: [],
    overrides,
    extraImages: {},
    format: "pdf",
    assetRoot,
  });
  it("a text layer naming the master's own font builds, identical to leaving it unset", async () => {
    const [named, unset] = await Promise.all([build({ name: { fontFamily: "poppins" } }), build()]);
    expect(Buffer.from(named.files[0].bytes).equals(Buffer.from(unset.files[0].bytes))).toBe(true);
  });
});

describe("buildLabel SVG aspect (#91)", () => {
  // A 50x100 SVG in the 70pt-wide collab slot. With no h the layer's box is
  // the asset's aspect at w — 70x140, as the App plans it — so leaving h
  // out must build exactly what an explicit h of 140 builds.
  const tall = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 100"><path d="M0 0H50V100H0Z"/></svg>');
  const build = (h: number | undefined) => {
    const master = lolevMaster();
    const slot = master.variants![0].layers.collabLeft as { h?: number };
    if (h === undefined) delete slot.h; else slot.h = h;
    return buildLabel({
      master,
      masterAssets: lolevAssets(),
      values: coerceValues(master, { name: "T", barcode: "850051366224" }, ["collab"]).values,
      enabledVariants: ["collab"],
      extraImages: { collabLeft: { name: "tall.svg", bytes: tall } },
      format: "pdf",
      assetRoot,
    });
  };
  it("an SVG image layer without h plans at the SVG's own aspect, not square", async () => {
    const [auto, explicit] = await Promise.all([build(undefined), build(140)]);
    expect(Buffer.from(auto.files[0].bytes).equals(Buffer.from(explicit.files[0].bytes))).toBe(true);
  });
});

describe("buildLabel tint", () => {
  it("keeps the original and tinted copies of one JPEG in the PDF and PSD", async () => {
    const bytes = new Uint8Array(jpeg.encode({ data: Buffer.alloc(16, 255), width: 2, height: 2 }).data);
    const result = await buildLabel({
      master: lolevMaster(), masterAssets: { customImages: {
        ...lolevAssets().customImages, shared: { name: "logo.jpg", bytes },
      } },
      values: { ...labradorite(), collabLeft: "shared", collabCenter: "shared" },
      enabledVariants: ["collab"], extraImages: {}, format: "all", assetRoot,
      overrides: { collabLeft: { tintRaster: true, style: { fill: "#ff0000" } } },
    });
    const pdf = await PDFDocument.load(result.files[0].bytes);
    const rasters = pdf.context.enumerateIndirectObjects().map(([, obj]) => obj)
      .filter((obj): obj is PDFRawStream => obj instanceof PDFRawStream
        && obj.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB"));
    expect(rasters.some((r) => Buffer.from(bytes).equals(r.getContents()))).toBe(true);
    const tinted = rasters.find((r) => r.dict.get(PDFName.of("Filter")) === PDFName.of("FlateDecode"))!;
    expect([...inflateSync(tinted.getContents()).subarray(0, 3)]).toEqual([255, 0, 0]);
    const none = () => { throw new Error("Canvas not initialized"); };
    initializeCanvas(none, (width, height) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData);
    try {
      const psd = readPsd(result.files[1].bytes, {
        skipCompositeImageData: true, useImageData: true, skipThumbnail: true,
      });
      for (const [name, expected] of [
        ["Text logo", [255, 0, 0, 255]],
        ["Graphic logo", [255, 255, 255, 255]],
      ] as const) {
        const layer = psd.children!.find((l) => l.name === name)!.children![0];
        expect([...layer.imageData!.data.slice(0, 4)]).toEqual(expected);
      }
    } finally {
      initializeCanvas(none, none);
    }
  });

  const build = (tint: boolean) => buildLabel({
    master: lolevMaster(),
    masterAssets: lolevAssets(),
    values: coerceValues(lolevMaster(), { name: "T", barcode: "850051366224" }, ["collab"]).values,
    enabledVariants: ["collab"],
    overrides: { collabLeft: { tintRaster: tint, style: { fill: "#ff0000" } } },
    extraImages: { collabLeft: { name: "l.png", bytes: whitePng() } },
    format: "pdf",
    assetRoot,
  });
  it("tints the raster's pixels with the chosen fill and leaves the untinted upload white", async () => {
    for (const tint of [true, false]) {
      const result = await build(tint);
      expect(result.warnings).toEqual([]);
      const doc = await PDFDocument.load(result.files[0].bytes);
      const image = doc.context.enumerateIndirectObjects().map(([, obj]) => obj).find((obj) =>
        obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
          && obj.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB")) as PDFRawStream;
      expect([...decodePDFRawStream(image).decode()]).toEqual(
        Array.from({ length: 4 }, () => tint ? [255, 0, 0] : [255, 255, 255]).flat(),
      );
    }
  });
});

describe("buildLabel missing art", () => {
  it("throws when an image value names an asset that was not loaded", async () => {
    await expect(buildLabel({
      master: lolevMaster(),
      masterAssets: lolevAssets(),
      values: coerceValues(lolevMaster(), { collabLeft: "missing" }, ["collab"]).values,
      enabledVariants: ["collab"],
      extraImages: {},
      format: "pdf",
      assetRoot,
    })).rejects.toThrow(/missing/i);
  });
});

it("CLI accepts optional null clears and dormant saved values, but rejects required clears (#270, #271)", async () => {
  const io = memIo();
  const master = lolevMaster();
  const description = master.layers.find((l) => l.id === "description")!;
  Object.assign(description, { width: 100 });
  io.files.set("/m.master", packMaster(master, lolevAssets()));
  const label = { formatVersion: 3 as const, masterId: master.id, enabledVariants: [],
    values: { collabLead: "Hidden" }, overrides: { description: { width: null }, collabLeft: { x: 50 } } };
  io.files.set("/x.label", packLabel(label as unknown as Parameters<typeof packLabel>[0], {}));
  expect(await io.run(["--master", "/m.master", "--label", "/x.label", "--out", "/out", "--format", "pdf"])).toBe(0);
  expect(io.stderr.join("")).toContain("Dormant layer");
  label.overrides.description = { width: null, size: null } as typeof label.overrides.description;
  io.files.set("/x.label", packLabel(label as unknown as Parameters<typeof packLabel>[0], {}));
  expect(await io.run(["--master", "/m.master", "--label", "/x.label", "--out", "/out", "--format", "pdf"])).toBe(1);
  expect(io.stderr.join("")).toContain("missing size");
});
it("CLI names unsupported WebP assets instead of sending them to the PNG decoder (#272)", async () => {
  const io = memIo();
  io.files.set("/texture.webp", new Uint8Array([1, 2, 3]));
  expect(await io.runLolev(["--out", "/out", "--format", "pdf", "--asset", "background=/texture.webp"])).toBe(1);
  expect(io.stderr.join("")).toContain("texture.webp: WEBP is not supported");
});
// Every type the CLI can't embed is named as itself, not only WebP.
it("CLI names any unsupported image type instead of sending it to the PNG decoder", async () => {
  const io = memIo();
  io.files.set("/texture.gif", new Uint8Array([1, 2, 3]));
  expect(await io.runLolev(["--out", "/out", "--format", "pdf", "--asset", "background=/texture.gif"])).toBe(1);
  expect(io.stderr.join("")).toContain("texture.gif: GIF is not supported by the CLI");
});
it("CLI prints a label's own legacy custom layer instead of skipping it as dormant", async () => {
  const io = memIo();
  const master = lolevMaster();
  io.files.set("/m.master", packMaster(master, lolevAssets()));
  const stamp = { ...structuredClone(master.layers.find((l) => l.id === "name")!), id: "custom-z", name: "Stamp",
    lines: [{ text: "STAMPZ", fill: "#F3CD80", layer: "metallic" }], y: 100 };
  const label = { formatVersion: 3 as const, masterId: master.id, enabledVariants: [],
    values: {}, overrides: {} as Record<string, unknown> };
  io.files.set("/plain.label", packLabel(label as unknown as Parameters<typeof packLabel>[0], {}));
  label.overrides = { "custom-z": stamp };
  io.files.set("/x.label", packLabel(label as unknown as Parameters<typeof packLabel>[0], {}));
  expect(await io.run(["--master", "/m.master", "--label", "/plain.label", "--out", "/a", "--format", "pdf"])).toBe(0);
  expect(await io.run(["--master", "/m.master", "--label", "/x.label", "--out", "/b", "--format", "pdf"])).toBe(0);
  expect(io.stderr.join("")).toBe("");
  const [a] = [...io.files].filter(([p]) => p.startsWith("/a/") && !p.includes("mask"));
  const [b] = [...io.files].filter(([p]) => p.startsWith("/b/") && !p.includes("mask"));
  // Poppler reads the printed glyphs independently of the planner and writer.
  const text = (bytes: Uint8Array) => execFileSync("pdftotext", ["-", "-"], { input: bytes, encoding: "utf8" });
  expect(text(a[1])).not.toContain("STAMPZ");
  expect(text(b[1])).toContain("STAMPZ");
});
it("CLI validates a label override against the layer its enabled variants produce", async () => {
  const io = memIo();
  const master = lolevMaster();
  Object.assign(master.layers.find((l) => l.id === "styleLine")!, { guideY: "bottom" });
  master.variants.push({ id: "alt", name: "Alt",
    layers: { styleLine: { guideY: "none", binding: { to: "name", side: "bottom", gap: 4 } } } } as never);
  io.files.set("/m.master", packMaster(master, lolevAssets()));
  const label = { formatVersion: 3 as const, masterId: master.id, enabledVariants: ["alt"],
    values: {}, overrides: { styleLine: { binding: { gap: 6 } } } };
  io.files.set("/x.label", packLabel(label as unknown as Parameters<typeof packLabel>[0], {}));
  expect(await io.run(["--master", "/m.master", "--label", "/x.label", "--out", "/out", "--format", "pdf"])).toBe(0);
  expect(io.stderr.join("")).toBe("");
});

// Task 11: the CLI prints a font the .master or .label carries, read from the
// file itself; one neither carries is an error naming the layer.
describe("runGenerate imported fonts", () => {
  const svn = () => readImportedFont([{
    name: "SVN-Poppins-Bold.ttf",
    bytes: new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "fonts", "SVN-Poppins-Bold.ttf"))),
  }]);
  /** Every BaseFont the PDF's font dictionaries name. */
  const baseFonts = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()
    .flatMap(([, obj]) => obj instanceof PDFDict && obj.get(PDFName.of("Type")) === PDFName.of("Font")
      ? [String(obj.get(PDFName.of("BaseFont")))] : []);
  const printPdf = (io: ReturnType<typeof memIo>) =>
    [...io.files].find(([p]) => p.startsWith("/out/") && p.endsWith(".pdf") && !p.endsWith("-mask.pdf"))![1];
  /** A .label whose name layer picks `fontFamily` and reads "RỒNG" (Ồ is not in Poppins). */
  const rongLabel = (fontFamily: ImportedFontId, fonts: LabelAssets["fonts"]) => {
    const lab = lolevMaster();
    return packLabel({
      formatVersion: 3, masterId: lab.id, enabledVariants: [],
      values: coerceValues(lab, { name: "RỒNG", barcode: "850051366224" }, []).values,
      overrides: { name: { fontFamily } },
    }, { fonts });
  };

  it("a .label's own imported font prints RỒNG and embeds SVN-Poppins", async () => {
    const { id, font } = await svn();
    const io = memIo();
    io.files.set("/x.label", rongLabel(id, { [id]: font }));
    expect(await io.runLolev(["--label", "/x.label", "--out", "/out", "--format", "all"]), io.stderr.join("")).toBe(0);
    expect(io.stderr.join("")).toBe("");
    expect((await baseFonts(printPdf(io))).some((n) => n.includes("SVN-Poppins"))).toBe(true);
  });

  it("a .master's imported font prints too", async () => {
    const { id, font } = await svn();
    const io = memIo();
    const master = lolevMaster();
    Object.assign(master.layers.find((l) => l.id === "name")!, { fontFamily: id });
    io.files.set("/m.master", packMaster(master, { ...lolevAssets(), fonts: { [id]: font } }));
    io.files.set("/v.json", json({ name: "RỒNG", barcode: "850051366224" }));
    expect(await io.run(["--master", "/m.master", "--values", "/v.json", "--out", "/out", "--format", "pdf"])).toBe(0);
    expect((await baseFonts(printPdf(io))).some((n) => n.includes("SVN-Poppins"))).toBe(true);
  });

  it("an imported font neither file carries fails, naming the layer", async () => {
    const { id } = await svn();
    const io = memIo();
    io.files.set("/x.label", rongLabel(id, undefined));
    expect(await io.runLolev(["--label", "/x.label", "--out", "/out", "--format", "pdf"])).toBe(1);
    expect(io.stderr.join("")).toContain(`job 1: name: imported font family ${id} is not in the master or label`);
    expect(io.stderr.join("")).toContain("Remedy:");
    expect([...io.files.keys()].some((p) => p.startsWith("/out/"))).toBe(false);
  });

  it("names the imported family when it cannot print a character", async () => {
    const { id, font } = await svn();
    const io = memIo();
    const lab = lolevMaster();
    io.files.set("/x.label", packLabel({
      formatVersion: 3, masterId: lab.id, enabledVariants: [],
      values: coerceValues(lab, { name: "Ale \u{1F37A}" }, []).values,
      overrides: { name: { fontFamily: id } },
    }, { fonts: { [id]: font } }));
    expect(await io.runLolev(["--label", "/x.label", "--check"])).toBe(1);
    expect(io.stderr.join("")).toMatch(/name: cannot print .*U\+1F37A.* in SVN-Poppins/);
  });
});
