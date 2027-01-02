import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString } from "pdf-lib";
import { unzipSync, zipSync } from "fflate";
import type { Page, Route } from "playwright-core";
import { PNG } from "pngjs";
import { readImportedFont } from "../src/fontImport";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { LabelFile, Layer, LayerValue } from "../src/model/layers";
import { starterMaster } from "../src/model/starterLayers";
import { command, expectLayer, fillLayer, openFile, operatorBrowser, recoverySnapshots, type OperatorBrowser } from "./operator-journey";

const evidence = process.env.CAPTIVA_OPERATOR_EVIDENCE_DIR;
let harness: OperatorBrowser;
beforeAll(async () => {
  if (evidence) mkdirSync(evidence, { recursive: true });
  harness = await operatorBrowser();
}, 45_000);
afterAll(async () => { await harness?.close(); }, 30_000);

const name = "OPERATOR 42";
const valueText = (value: LayerValue | undefined) =>
  Array.isArray(value) ? value.map(line => line.text).join("\n") : value;

function readLabel(bytes: Uint8Array): LabelFile {
  const { label } = unpackLabel(bytes);
  if (!label) throw new Error("Expected a v3 label download, not a legacy document");
  return label;
}

/** Read emitted glyphs through the PDF's own Unicode maps, not its metadata
 * or a second invocation of the production renderer. */
function pdfText(doc: PDFDocument): string {
  function decoded(stream: unknown): string {
    if (!(stream instanceof PDFRawStream)) throw new Error("Expected a PDF stream");
    return new TextDecoder().decode(decodePDFRawStream(stream).decode());
  }
  const page = doc.getPage(0);
  const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  const maps = new Map<string, Map<string, string>>();
  for (const [fontName, ref] of fonts.entries()) {
    const font = doc.context.lookup(ref, PDFDict);
    const text = decoded(font.lookup(PDFName.of("ToUnicode")));
    maps.set(fontName.toString().slice(1), new Map([...text.matchAll(/^<([\da-f]+)>\s+<([\da-f]+)>$/gim)]
      .map(([, glyph, unicode]) => [glyph.toUpperCase(), Buffer.from(unicode, "hex").swap16().toString("utf16le")])));
  }
  const contents = page.node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  let selected: Map<string, string> | undefined;
  let result = "";
  for (const ref of refs) {
    const text = decoded(doc.context.lookup(ref));
    for (const match of text.matchAll(/\/([^\s]+)\s+[\d.]+\s+Tf|<([\da-f]+)>\s*Tj/gi)) {
      if (match[1]) selected = maps.get(match[1]);
      else for (const glyph of match[2].match(/.{4}/g) ?? []) result += selected?.get(glyph.toUpperCase()) ?? "";
    }
  }
  return result;
}

it("creates, edits, downloads Save Label, reopens the saved file and exports its real print content", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", name);
    await fillLayer(page, "abv", "6.4");
    const saved = await harness.download(page, "Save Label");
    expect(saved.name).toMatch(/\.label$/);
    const original = readLabel(saved.bytes);
    expect(original.masterId).toBe("starter");
    expect(valueText(original.values.name)).toBe(name);
    expect(valueText(original.values.abv)).toBe("6.4");

    await command(page, "New Tab");
    await expect.poll(() => page.getByRole("tab").count()).toBe(2);
    await openFile(page, "Open Label…", saved.path);
    await expectLayer(page, "name", name);
    await expectLayer(page, "abv", "6.4");
    // Re-serialize the opened UI document, rather than only inspecting the
    // original download, so the open path cannot silently drop a field.
    const reopened = await harness.download(page, "Save Label As…");
    expect(readLabel(reopened.bytes)).toEqual(original);

    const exported = await harness.download(page, "Export PDF");
    expect(exported.name).toMatch(/\.pdf$/);
    const pdf = await PDFDocument.load(exported.bytes);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getWidth()).toBeCloseTo((8 + 2 * 0.0635) * 72, 3);
    expect(pdf.getPage(0).getHeight()).toBeCloseTo((5 + 2 * 0.0635) * 72, 3);
    const printed = pdfText(pdf);
    expect(printed).toContain(name);
    expect(printed).toContain("6.4% alc by vol");
    const properties = pdf.catalog.lookup(PDFName.of("OCProperties"), PDFDict);
    const plates = properties.lookup(PDFName.of("OCGs"), PDFArray).asArray().map(ref =>
      pdf.context.lookup(ref, PDFDict).lookup(PDFName.of("Name"), PDFString).decodeText());
    expect(plates).toContain("White Ink");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps same-named labels independent through repeated edits, undo, a cancelled close and save-on-close", async () => {
  const seed = await harness.context();
  const inputs: string[] = [];
  try {
    const page = await harness.open(seed.context);
    for (const [index, title] of ["ALPHA ORIGINAL", "BETA ORIGINAL"].entries()) {
      if (index) await command(page, "New Tab");
      await fillLayer(page, "name", title);
      await fillLayer(page, "abv", "5.1");
      const saved = await harness.download(page, "Save Label");
      const folder = join(harness.directory, `same-name-${index}`);
      mkdirSync(folder);
      const path = join(folder, "release.label");
      writeFileSync(path, saved.bytes);
      inputs.push(path);
    }
    expect(seed.errors).toEqual([]);
  } finally { await seed.context.close(); }

  const operator = await harness.context();
  const outputs: string[] = [];
  try {
    const page = await harness.open(operator.context);
    for (const path of inputs) await openFile(page, "Open Label…", path);
    await expectLayer(page, "name", "BETA ORIGINAL");
    await page.getByRole("tab").first().click();
    await expectLayer(page, "name", "ALPHA ORIGINAL");
    await fillLayer(page, "name", "ALPHA DRAFT ONE");
    await fillLayer(page, "name", "ALPHA DRAFT TWO");
    await fillLayer(page, "abv", "6.7");
    await command(page, "Undo");
    await expectLayer(page, "abv", "5.1");
    await expectLayer(page, "name", "ALPHA DRAFT TWO");
    await command(page, "Redo");
    await expectLayer(page, "abv", "6.7");
    await fillLayer(page, "name", "ALPHA FINAL");

    await page.getByRole("tab").last().click();
    await expectLayer(page, "name", "BETA ORIGINAL");
    await expectLayer(page, "abv", "5.1");
    await fillLayer(page, "name", "BETA FINAL");
    await command(page, "Close Tab");
    const close = page.getByRole("dialog", { name: "Close “release”?", exact: true });
    await close.getByRole("button", { name: "Cancel", exact: true }).click();
    await close.waitFor({ state: "hidden" });
    await expectLayer(page, "name", "BETA FINAL");
    await command(page, "Close Tab");
    const [download] = await Promise.all([
      page.waitForEvent("download"), close.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    const beta = join(harness.directory, "beta-after-close.label");
    await download.saveAs(beta);
    expect(await download.failure()).toBeNull();
    await close.waitFor({ state: "hidden" });
    await expectLayer(page, "name", "ALPHA FINAL");
    await expectLayer(page, "abv", "6.7");
    outputs.push((await harness.download(page, "Save Label")).path, beta);
    for (const [index, path] of inputs.entries()) {
      expect(valueText(readLabel(readFileSync(path)).values.name)).toBe(["ALPHA ORIGINAL", "BETA ORIGINAL"][index]);
    }
    expect(operator.errors).toEqual([]);
    expect(operator.external).toEqual([]);
  } finally { await operator.context.close(); }

  const recipient = await harness.context();
  try {
    const page = await harness.open(recipient.context);
    for (const [index, path] of outputs.entries()) {
      await openFile(page, "Open Label…", path);
      const title = ["ALPHA FINAL", "BETA FINAL"][index];
      const abv = ["6.7", "5.1"][index];
      await expectLayer(page, "name", title);
      await expectLayer(page, "abv", abv);
      expect(readLabel((await harness.download(page, "Save Label As…")).bytes)).toEqual(readLabel(readFileSync(path)));
      const printed = pdfText(await PDFDocument.load((await harness.download(page, "Export PDF")).bytes));
      expect(printed).toContain(title);
      expect(printed).toContain(`${abv}% alc by vol`);
      expect(printed).not.toContain(index ? "ALPHA" : "BETA");
      expect(printed).not.toContain("ORIGINAL");
      expect(printed).not.toContain("DRAFT");
    }
    expect(recipient.errors).toEqual([]);
    expect(recipient.external).toEqual([]);
  } finally { await recipient.context.close(); }
}, 60_000);

it("rejects mixed wrong and incomplete files without replacing an unsaved label or changing its source", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", "SAVED SOURCE");
    await fillLayer(page, "abv", "4.3");
    const source = await harness.download(page, "Save Label");
    const raster = new PNG({ width: 2, height: 2 });
    raster.data.fill(255);
    const cases = [
      { name: "damaged.label", bytes: new Uint8Array([1, 2, 3]), error: "Archive is damaged or incomplete." },
      { name: "wrong-kind.label", bytes: packMaster(starterMaster(), {}), error: "This is a master document." },
      { name: "artwork.label", bytes: PNG.sync.write(raster), error: "This is an image, not a Captiva document." },
      { name: "incomplete.zip", bytes: zipSync({ "source.label": source.bytes }), error: "The portable project ZIP is malformed or unsafe." },
    ];
    await fillLayer(page, "name", "UNSAVED SURVIVOR");
    await fillLayer(page, "abv", "7.9");
    for (const item of cases) {
      const path = join(harness.directory, item.name);
      writeFileSync(path, item.bytes);
      if (item.name.endsWith(".zip")) {
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser"), command(page, "Open portable project…"),
        ]);
        await chooser.setFiles(path);
        await page.getByText(item.error, { exact: false }).waitFor();
      } else {
        await openFile(page, "Open Label…", path, item.error);
      }
      await expectLayer(page, "name", "UNSAVED SURVIVOR");
      await expectLayer(page, "abv", "7.9");
      // Rejected provisional tabs must roll back, not strand the draft behind
      // an empty document that the next Save could mistakenly replace.
      expect(await page.getByRole("tab").count()).toBe(1);
      expect(await page.getByRole("tab", { selected: true }).getAttribute("aria-label")).toContain("(unsaved changes)");
      expect(new Uint8Array(readFileSync(path))).toEqual(new Uint8Array(item.bytes));
    }
    const saved = await harness.download(page, "Save Label");
    const result = readLabel(saved.bytes);
    expect(valueText(result.values.name)).toBe("UNSAVED SURVIVOR");
    expect(valueText(result.values.abv)).toBe("7.9");
    expect(new Uint8Array(readFileSync(source.path))).toEqual(source.bytes);
    await command(page, "New Tab");
    await openFile(page, "Open Label…", saved.path);
    await expectLayer(page, "name", "UNSAVED SURVIVOR");
    await expectLayer(page, "abv", "7.9");
    expect(readLabel((await harness.download(page, "Save Label As…")).bytes)).toEqual(result);
    const printed = pdfText(await PDFDocument.load((await harness.download(page, "Export PDF")).bytes));
    expect(printed).toContain("UNSAVED SURVIVOR");
    expect(printed).toContain("7.9% alc by vol");
    expect(printed).not.toContain("SAVED SOURCE");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("opens a complex existing master project with private overrides, variants, artwork and type in a clean browser library", async () => {
  const fontName = "SVN-Poppins-Regular.ttf";
  const fontFile = new Uint8Array(readFileSync(join("tests/fixtures/fonts", fontName)));
  const { id, font } = await readImportedFont([{ name: fontName, bytes: fontFile }]);
  const master = { ...starterMaster(), id: "original", name: "Visiting brewery", fontFamily: id };
  master.variants.push({ id: "seasonal", name: "Seasonal", layers: {
    volume: { lines: [{ text: "SEASONAL RELEASE", fill: "#163b32", layer: "metallic" }] },
  } });
  const privateLabel: LabelFile = {
    formatVersion: 3, masterId: master.id, enabledVariants: ["seasonal"],
    values: { name: "ARRIVAL DRAFT", abv: "5.2" },
    overrides: {
      name: { size: 17, style: { fill: "#163b32" } },
      "private-note": {
        id: "private-note", name: "Private note", kind: "text", enabled: true,
        x: 290, y: 220, anchor: "center", align: "center", size: 10,
        lines: [{ text: "PRIVATE RESERVE", fill: "#163b32", layer: "metallic" }],
        style: { fill: "#163b32", layer: "metallic" },
      },
      "private-badge": {
        id: "private-badge", name: "Private badge", kind: "image", enabled: true,
        x: 275, y: 140, anchor: "left", w: 30, h: 30, asset: "private-art",
        style: { fill: "#ffffff", layer: "metallic" },
      },
    },
    dormant: {
      values: { retired: "KEPT FOR LATER" }, variants: ["retired-season"],
      variantOrder: ["retired-season", "seasonal"],
    },
  };
  const background = new PNG({ width: 8, height: 8 });
  background.data.fill(192);
  const texture = { name: "beer.png", bytes: new Uint8Array(PNG.sync.write(background)) };
  const source = join(harness.directory, "original.master");
  const masterBytes = packMaster(master, { texture, fonts: { [id]: font } });
  writeFileSync(source, masterBytes);
  const badge = {
    name: "private-badge.svg",
    bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><rect width="30" height="30" fill="#163b32"/></svg>'),
  };
  const originalLabel = join(harness.directory, "private-reserve.label");
  const labelBytes = packLabel(privateLabel, { customImages: { "private-art": badge } });
  writeFileSync(originalLabel, labelBytes);

  const sender = await harness.context();
  let contents: Record<string, Uint8Array>;
  try {
    const page = await harness.open(sender.context);
    await openFile(page, "Open Master…", source);
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(master.name);
    await openFile(page, "Open Label…", originalLabel);
    await expectLayer(page, "name", "ARRIVAL DRAFT");
    await expectLayer(page, "private-note", "PRIVATE RESERVE");
    await fillLayer(page, "name", "DISCARDED DRAFT");
    await command(page, "Undo");
    await expectLayer(page, "name", "ARRIVAL DRAFT");
    await fillLayer(page, "name", name);
    const project = await harness.download(page, "Export portable project…");
    contents = unzipSync(project.bytes);
    const direct = await harness.context();
    try {
      const editor = await harness.open(direct.context);
      const [chooser] = await Promise.all([editor.waitForEvent("filechooser"), command(editor, "Open portable project…")]);
      await chooser.setFiles(project.path);
      const title = project.name.replace(/\.zip$/, "");
      await editor.getByRole("tab", { selected: true, name: `${title} (unsaved changes)`, exact: true }).waitFor();
      await expectLayer(editor, "name", name);
      const copy = unpackLabel((await harness.download(editor, "Save Label As…")).bytes);
      const archived = readLabel(contents[Object.keys(contents).find(key => key.endsWith(".label"))!]);
      expect(copy.label?.masterId).not.toBe(archived.masterId);
      expect(copy.assets.texture?.bytes).toEqual(texture.bytes);
      expect(copy.assets.fonts?.[id]?.faces.regular.bytes).toEqual(fontFile);
      expect(copy.assets.customImages?.["private-art"]?.bytes).toEqual(badge.bytes);
      expect(copy.label?.overrides).toEqual(privateLabel.overrides);
      expect(copy.label?.enabledVariants).toEqual(privateLabel.enabledVariants);
      expect(copy.label?.dormant).toEqual(privateLabel.dormant);
      const printing = harness.download(editor, "Export PDF");
      const preflight = editor.getByRole("dialog", { name: "Print preflight", exact: true });
      await preflight.getByText(/Requested weight 600 prints with SVN-Poppins \(weight 400\)/).waitFor();
      await preflight.getByText(/Requested weight 700 prints with SVN-Poppins \(weight 400\)/).first().waitFor();
      await preflight.getByRole("button", { name: "Export anyway", exact: true }).click();
      const printed = pdfText(await PDFDocument.load((await printing).bytes));
      expect(printed).toContain(name);
      expect(printed).toContain("PRIVATE RESERVE");
      expect(printed).toContain("SEASONAL RELEASE");
      expect(printed).toContain("5.2% alc by vol");
      expect(printed).not.toContain("DRAFT");
      if (evidence) {
        await editor.getByText("Building PDF…", { exact: true }).waitFor({ state: "hidden" });
        await editor.screenshot({ path: join(evidence, "complex-private-project.png"), animations: "disabled" });
      }
      expect(direct.errors).toEqual([]);
      expect(direct.external).toEqual([]);
    } finally { await direct.context.close(); }
    expect(readLabel((await harness.download(page, "Save Label")).bytes).masterId).toBe(master.id);
    expect(new Uint8Array(readFileSync(source))).toEqual(masterBytes);
    expect(new Uint8Array(readFileSync(originalLabel))).toEqual(labelBytes);
    expect(sender.errors).toEqual([]);
    expect(sender.external).toEqual([]);
  } finally { await sender.context.close(); }

  const folder = join(harness.directory, "Moved project");
  mkdirSync(folder);
  const labelFile = Object.keys(contents).find(key => /^[\w-]+\.label$/.test(key))!;
  const masterFile = labelFile.replace(/\.label$/, ".master");
  writeFileSync(join(folder, labelFile), contents[labelFile]);
  writeFileSync(join(folder, masterFile), contents[masterFile]);
  const exported = readLabel(contents[labelFile]);
  expect(exported.masterId).not.toBe(master.id);

  const recipient = await harness.context();
  try {
    const page = await harness.open(recipient.context);
    await command(page, "Master Library…");
    await page.getByRole("button", { name: "Master usage…" }).click();
    const usage = page.getByRole("dialog", { name: "Master usage", exact: true });
    const chooser = page.waitForEvent("filechooser");
    await usage.getByRole("button", { name: "Choose usage folder" }).click();
    await (await chooser).setFiles(folder);
    await usage.getByText(`ID matched: ${labelFile}`, { exact: true }).waitFor({ state: "visible" });
    expect(await usage.textContent()).toContain(exported.masterId);
    await usage.getByRole("button", { name: "Back", exact: true }).click();
    await usage.waitFor({ state: "hidden" });
    await page.getByRole("dialog", { name: "Master Library" }).getByRole("button", { name: "Close", exact: true }).first().click();
    await openFile(page, "Open Master…", join(folder, masterFile));
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(master.name);
    await openFile(page, "Open Label…", join(folder, labelFile));
    await page.getByRole("tab", { selected: true, name: labelFile.replace(/\.label$/, ""), exact: true }).waitFor();
    await expectLayer(page, "name", name);
    const saved = unpackLabel((await harness.download(page, "Save Label As…")).bytes);
    expect(saved.label?.masterId).toBe(exported.masterId);
    expect(saved.assets.texture?.bytes).toEqual(texture.bytes);
    expect(saved.assets.fonts?.[id]?.faces.regular.bytes).toEqual(fontFile);
    expect(saved.assets.customImages?.["private-art"]?.bytes).toEqual(badge.bytes);
    expect(saved.label?.overrides).toEqual(privateLabel.overrides);
    expect(saved.label?.enabledVariants).toEqual(privateLabel.enabledVariants);
    expect(saved.label?.dormant).toEqual(privateLabel.dormant);
    await expectLayer(page, "private-note", "PRIVATE RESERVE");
    expect(recipient.errors).toEqual([]);
    expect(recipient.external).toEqual([]);
  } finally { await recipient.context.close(); }
}, 60_000);

it("cancels a displacement review, then switches master and undoes without losing label edits", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", name);
    await fillLayer(page, "abv", "7.2");
    const saved = await harness.download(page, "Save Label");
    const original = readLabel(saved.bytes);
    const base = starterMaster();
    const target = { ...base, id: "operator-no-name", name: "Operator no name",
      layers: base.layers.filter(layer => layer.id !== "name") };
    const masterPath = join(harness.directory, "operator-no-name.master");
    writeFileSync(masterPath, packMaster(target, {}));

    await openFile(page, "Open Master…", masterPath);
    const review = page.getByRole("dialog", { name: "Switch master", exact: true });
    await review.getByText("Fields set aside", { exact: true }).waitFor({ state: "visible" });
    await review.getByText("Name", { exact: true }).waitFor({ state: "visible" });
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await review.waitFor({ state: "hidden" });
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain("Starter");
    const cancelled = await harness.download(page, "Save Label As…");
    expect(readLabel(cancelled.bytes)).toEqual(original);

    await openFile(page, "Open Master…", masterPath);
    await review.getByRole("button", { name: "Switch master", exact: true }).click();
    await review.waitFor({ state: "hidden" });
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(target.name);
    await expect.poll(() => page.locator('[data-layer-id="name"]:visible').count()).toBe(0);
    const switched = readLabel((await harness.download(page, "Save Label")).bytes);
    expect(switched.masterId).toBe(target.id);
    expect(switched.values.name).toBeUndefined();
    expect(switched.dormant?.values.name).toEqual(original.values.name);
    expect(switched.values.abv).toEqual(original.values.abv);

    await command(page, "Undo");
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain("Starter");
    await expectLayer(page, "name", name);
    const restored = readLabel((await harness.download(page, "Save Label")).bytes);
    expect(restored).toEqual(original);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps three labels independent through an extended editing session and repeated saves, then reopens every persisted revision", async () => {
  const operator = await harness.context();
  const revisions: { path: string; title: string; abv: string; label: LabelFile }[] = [];
  const titles = ["ALPINE", "BIRCH", "CEDAR"];
  try {
    const page = await harness.open(operator.context);
    for (let index = 0; index < titles.length; index++) {
      if (index) await command(page, "New Tab");
      await fillLayer(page, "name", `${titles[index]} START`);
      await fillLayer(page, "abv", "4.0");
      await harness.download(page, "Save Label");
    }
    for (let round = 1; round <= 4; round++) {
      // Reverse alternate passes so neither active-tab order nor a shared
      // last-saved document can accidentally make all three outputs agree.
      const order = round % 2 ? [0, 1, 2] : [2, 1, 0];
      for (const index of order) {
        await page.getByRole("tab").nth(index).click();
        const previous = round === 1 ? `${titles[index]} START` : `${titles[index]} RELEASE ${round - 1}`;
        await expectLayer(page, "name", previous);
        const title = `${titles[index]} RELEASE ${round}`;
        const abv = `${4 + index}.${round}`;
        await fillLayer(page, "name", title);
        await fillLayer(page, "abv", abv);
        await command(page, "Undo");
        await expectLayer(page, "abv", round === 1 ? "4.0" : `${4 + index}.${round - 1}`);
        await command(page, "Redo");
        await expectLayer(page, "abv", abv);
        const saved = await harness.download(page, "Save Label");
        const label = readLabel(saved.bytes);
        expect(valueText(label.values.name)).toBe(title);
        expect(valueText(label.values.abv)).toBe(abv);
        await expect.poll(() => page.getByRole("tab", {
          selected: true, name: /\(unsaved changes\)$/,
        }).count()).toBe(0);
        // Keep each actual download, including superseded revisions.
        revisions.push({ path: saved.path, title, abv, label });
        if (evidence && round === 4) writeFileSync(join(evidence, `${titles[index].toLowerCase()}-final.label`), saved.bytes);
      }
    }
    if (evidence) await page.screenshot({ path: join(evidence, "extended-three-tab-session.png"), animations: "disabled" });
    expect(operator.errors).toEqual([]);
    expect(operator.external).toEqual([]);
  } finally { await operator.context.close(); }

  const recipient = await harness.context();
  try {
    const page = await harness.open(recipient.context);
    for (const revision of revisions) {
      await openFile(page, "Open Label…", revision.path);
      await expectLayer(page, "name", revision.title);
      await expectLayer(page, "abv", revision.abv);
      const reopened = await harness.download(page, "Save Label As…");
      expect(readLabel(reopened.bytes)).toEqual(revision.label);
      await command(page, "Close Tab");
    }
    // Real print content from the latest revision of each independent label.
    for (const title of titles) {
      const revision = revisions.find(item => item.title === `${title} RELEASE 4`)!;
      await openFile(page, "Open Label…", revision.path);
      const pdf = await harness.download(page, "Export PDF");
      const printed = pdfText(await PDFDocument.load(pdf.bytes));
      expect(printed).toContain(revision.title);
      expect(printed).toContain(`${revision.abv}% alc by vol`);
      for (const other of titles.filter(item => item !== title)) expect(printed).not.toContain(other);
      expect(printed).not.toContain("RELEASE 3");
      if (evidence) writeFileSync(join(evidence, `${title.toLowerCase()}-final.pdf`), pdf.bytes);
      await command(page, "Close Tab");
    }
    expect(recipient.errors).toEqual([]);
    expect(recipient.external).toEqual([]);
  } finally { await recipient.context.close(); }
}, 90_000);

it("interrupts an in-flight production export with a renderer crash, restores all tabs through a second crash and retries without stale output", async () => {
  const { context, errors, external } = await harness.context();
  const workerScript = /\/assets\/worker-[^/]+\.js$/;
  const interruption = new EventEmitter();
  const workerGate = once(interruption, "release");
  try {
    let page = await harness.open(context);
    await fillLayer(page, "name", "SAVED BEFORE INTERRUPTION");
    const source = await harness.download(page, "Save Label");
    const expected = [
      { title: "CRASH ALPHA", abv: "5.1" },
      { title: "CRASH BETA", abv: "6.2" },
      { title: "CRASH GAMMA", abv: "7.3" },
    ];
    for (const [index, label] of expected.entries()) {
      if (index) await command(page, "New Tab");
      await fillLayer(page, "name", label.title);
      await fillLayer(page, "abv", label.abv);
    }
    async function committed() {
      await expect.poll(async () => {
        const labels = (await recoverySnapshots(page)).map(snapshot => readLabel(new Uint8Array(snapshot.bytes)));
        return expected.every(item => labels.some(label =>
          valueText(label.values.name) === item.title && valueText(label.values.abv) === item.abv));
      }, { timeout: 10_000 }).toBe(true);
    }
    await committed();
    const downloads: string[] = [];
    page.on("download", download => downloads.push(download.suggestedFilename()));
    // Delay only a real production worker response. No replacement worker,
    // synthetic export result or recovery record is injected.
    async function delayWorker(route: Route) {
      await workerGate;
      await route.abort("aborted");
    }
    await context.route(workerScript, delayWorker);
    await Promise.all([
      page.waitForRequest(workerScript),
      command(page, "Export PDF"),
    ]);
    await page.getByText("Building PDF…", { exact: true }).waitFor();
    if (evidence) await page.screenshot({ path: join(evidence, "interrupted-export-in-flight.png"), animations: "disabled" });
    expect(downloads).toEqual([]);
    page = await restartAfterCrash(page);
    interruption.emit("release");
    await context.unroute(workerScript, delayWorker);
    let recovery = page.getByRole("dialog", { name: "Restore unsaved changes?", exact: true });
    if (evidence) await page.screenshot({ path: join(evidence, "restore-three-tabs.png"), animations: "disabled" });
    await recovery.getByRole("button", { name: "Restore All", exact: true }).click();
    await recovery.waitFor({ state: "hidden" });
    expect(await page.getByRole("tab").count()).toBe(3);
    for (const [index, label] of expected.entries()) {
      await page.getByRole("tab").nth(index).click();
      await expectLayer(page, "name", label.title);
      await expectLayer(page, "abv", label.abv);
    }
    // Recovery must itself become durable, including a hidden tab edited
    // after restoration, before the renderer is lost for a second time.
    await page.getByRole("tab").first().click();
    expected[0].title = "CRASH ALPHA SECOND SESSION";
    await fillLayer(page, "name", expected[0].title);
    await page.getByRole("tab").last().click();
    await committed();
    page = await restartAfterCrash(page);
    recovery = page.getByRole("dialog", { name: "Restore unsaved changes?", exact: true });
    await recovery.getByRole("button", { name: "Restore All", exact: true }).click();
    await recovery.waitFor({ state: "hidden" });
    expect(await page.getByRole("tab").count()).toBe(3);
    const recoveredFiles: { path: string; title: string; abv: string }[] = [];
    for (let index = 0; index < expected.length; index++) {
      await page.getByRole("tab").nth(index).click();
      const saved = await harness.download(page, "Save Label");
      const persisted = readLabel(saved.bytes);
      const label = expected.find(item => item.title === valueText(persisted.values.name));
      if (!label) throw new Error(`Unexpected recovered label: ${valueText(persisted.values.name)}`);
      expect(valueText(persisted.values.abv)).toBe(label.abv);
      await expectLayer(page, "name", label.title);
      await expectLayer(page, "abv", label.abv);
      recoveredFiles.push({ path: saved.path, ...label });
      const pdf = await harness.download(page, "Export PDF");
      const printed = pdfText(await PDFDocument.load(pdf.bytes));
      expect(printed).toContain(label.title);
      expect(printed).toContain(`${label.abv}% alc by vol`);
      expect(printed).not.toContain("SAVED BEFORE INTERRUPTION");
      for (const other of expected.filter(item => item !== label)) expect(printed).not.toContain(other.title);
      if (evidence) {
        writeFileSync(join(evidence, `recovered-${index}.label`), saved.bytes);
        writeFileSync(join(evidence, `recovered-${index}.pdf`), pdf.bytes);
      }
    }
    expect(recoveredFiles.map(file => file.title).sort()).toEqual(expected.map(label => label.title).sort());
    expect(downloads).toEqual([]);
    expect(new Uint8Array(readFileSync(source.path))).toEqual(source.bytes);
    if (evidence) {
      await page.getByText("Building PDF…", { exact: true }).waitFor({ state: "hidden" });
      await page.screenshot({ path: join(evidence, "twice-recovered-workspace.png"), animations: "disabled" });
    }
    await page.reload();
    await page.getByRole("combobox", { name: "Master", exact: true }).waitFor();
    await recovery.waitFor({ state: "hidden" });
    for (const file of recoveredFiles) {
      await openFile(page, "Open Label…", file.path);
      await expectLayer(page, "name", file.title);
      await expectLayer(page, "abv", file.abv);
      expect(readLabel((await harness.download(page, "Save Label As…")).bytes)).toEqual(readLabel(readFileSync(file.path)));
    }
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    interruption.emit("release");
    await context.close();
  }
}, 90_000);

async function approve(page: Page) {
  await command(page, "Artwork approval…");
  return saveProof(page);
}

async function saveProof(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Artwork approval", exact: true });
  const [proof] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Approve and save proof…", exact: true }).click(),
  ]);
  await page.getByText("Matches approved artwork", { exact: true }).waitFor();
  return proof;
}

async function restartAfterCrash(page: Page) {
  const context = page.context();
  const url = page.url();
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent("crash");
  // A crashed renderer cannot always acknowledge the request. Require the
  // crash event itself, then reopen in the original storage partition.
  void cdp.send("Page.crash").catch((error: unknown) => error);
  await crashed;
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await reopened.getByRole("dialog", { name: "Restore unsaved changes?", exact: true }).waitFor();
  return reopened;
}

async function printBatch(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Batch PDF export", exact: true });
  await dialog.getByRole("button", { name: "Build batch ZIP" }).click();
  const [result] = await Promise.all([
    page.waitForEvent("download"), dialog.getByRole("button", { name: "Save ZIP…" }).click(),
  ]);
  return unzipSync(readFileSync(await result.path()));
}

async function openCodes(page: Page, id: string, layers: Layer[]) {
  const master = { ...starterMaster(), id, name: `Print ${id}`, layers };
  const path = join(harness.directory, `${id}.master`);
  writeFileSync(path, packMaster(master, {}));
  await openFile(page, "Open Master…", path);
  await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(master.name);
}

const qr = {
  kind: "qr", id: "destination", name: "Destination", enabled: true, x: 240, y: 70, anchor: "left",
  size: 65, value: "https://example.org/print?batch=42", qrStyle: "square", style: { fill: "#000000", layer: "white" },
} as const;

it("decodes real rotated and upright codes in the approved PDF, offline at both resolutions", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    const bars = { kind: "barcode", anchor: "left", enabled: true, h: 25, moduleW: 1, showDigits: false, style: qr.style } as const;
    await openCodes(page, "readable", [
      { ...bars, id: "upc", name: "UPC", symbology: "upc-a", value: "0 36000 29145 2", rotation: 90, x: 60, y: 60 },
      { ...bars, id: "ean", name: "EAN", symbology: "ean-13", value: "4006381333931", x: 100, y: 215 },
      { ...bars, id: "lot", name: "Lot", symbology: "code-128", value: "LOT-42", x: 270, y: 215 },
      qr, { ...qr, id: "blank", value: "" }, { ...qr, id: "off", value: "not printed", enabled: false },
    ]);
    await command(page, "Artwork approval…");
    const dialog = page.getByRole("dialog", { name: "Artwork approval", exact: true });
    await dialog.getByRole("button", { name: "Approve and save proof…" }).click();
    const warning = await dialog.getByRole("alert").innerText();
    expect(warning).toContain("The QR uses a placeholder");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "Approve anyway and save…" }).click(),
    ]);
    const files = unzipSync(readFileSync(await download.path()));
    const notes = new TextDecoder().decode(files["print-specs.txt"]);
    expect(notes).toContain("The QR uses a placeholder");
    for (const value of ["036000291452", "4006381333931", "LOT-42", qr.value]) {
      expect(notes).toContain(`"${value}": matched at 300 and 600 dpi`);
    }
    expect(notes).not.toContain("not printed");
    expect(notes).toContain(createHash("sha256").update(files["approved.pdf"]).digest("hex"));
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("rejects a covered QR that reads another destination and an invisible code without recording approval", async () => {
  const { context, errors } = await harness.context();
  try {
    const page = await harness.open(context);
    const hidden = { ...qr, style: { ...qr.style, fill: "#FFFFFF" as const } };
    await openCodes(page, "obscured", [
      hidden, { ...qr, id: "cover", name: "Cover", value: "https://example.org/different" },
      { ...hidden, id: "invisible", name: "Invisible", x: 90 },
    ]);
    const downloads: string[] = [];
    page.on("download", item => downloads.push(item.suggestedFilename()));
    await command(page, "Artwork approval…");
    const dialog = page.getByRole("dialog", { name: "Artwork approval", exact: true });
    await dialog.getByRole("button", { name: "Approve and save proof…" }).press("Enter");
    const warnings = await dialog.getByRole("alert").innerText();
    expect(warnings).toContain("Later artwork may cover the code");
    expect(warnings).toContain("The code may lack print contrast");
    expect(downloads).toEqual([]);
    // Acknowledging the recommendations must not bypass the PDF scan.
    await dialog.getByRole("button", { name: "Approve anyway and save…" }).press("Enter");
    const alert = dialog.getByRole("alert").filter({ hasText: "Destination at 300 dpi" });
    const failure = await alert.innerText();
    for (const dpi of [300, 600]) {
      expect(failure).toContain(`Destination at ${dpi} dpi: expected ${qr.value}, read https://example.org/different`);
      expect(failure).toContain(`Invisible at ${dpi} dpi: could not read the code.`);
    }
    expect(await alert.evaluate(node => document.activeElement === node)).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(downloads).toEqual([]);
    expect(readLabel((await harness.download(page, "Save Label As…")).bytes).approval).toBeUndefined();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps the exact approved proof, detects print and settings changes, and lets the operator remove approval", async () => {
  const { context, errors } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", name);
    await page.getByRole("button", { name: "Print Preflight…", exact: true }).click();
    const preflight = page.getByRole("dialog", { name: "Print preflight", exact: true });
    await preflight.getByRole("button", { name: "Artwork approval…", exact: true }).click();
    const approval = page.getByRole("dialog", { name: "Artwork approval", exact: true });
    await approval.getByText(name, { exact: true }).waitFor();
    await approval.getByText("PDF with White Ink", { exact: true }).waitFor();
    const proof = await saveProof(page);
    const files = unzipSync(readFileSync(await proof.path()));
    expect(pdfText(await PDFDocument.load(files["approved.pdf"]))).toContain(name);
    const metadata = JSON.parse(new TextDecoder().decode(files["approval.json"]));
    expect(metadata).toMatchObject({ pair: false, cmyk: false, dpi: 600, bleedIn: 0.0635 });
    expect(metadata.sha256["approved.pdf"]).toBe(createHash("sha256").update(files["approved.pdf"]).digest("hex"));
    const instructions = new TextDecoder().decode(files["print-specs.txt"]);
    expect(instructions).toContain(name);
    expect(instructions).toContain("No enabled barcode or QR layers with a value.");
    expect(instructions).toContain("overprinting White Ink spot plate. No separate mask.");
    expect(metadata.sheetSha256).toBe(createHash("sha256").update(files["print-specs.txt"]).digest("hex"));
    // A proof isn't the editable label. Save it from the approval notice,
    // without re-opening a menu or silently overwriting the document.
    const save = page.getByRole("button", { name: "Save Label", exact: true });
    const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
    const path = join(harness.directory, "signed-off.label");
    await download.saveAs(path);
    await save.waitFor({ state: "hidden" });
    expect(readLabel(readFileSync(path)).approval).toEqual({
      approvedAt: metadata.approvedAt, artwork: metadata.artwork, pair: false, cmyk: false, dpi: 600, bleedIn: 0.0635,
    });
    await fillLayer(page, "name", "NEW LABEL");
    await command(page, "Export PDF");
    const review = page.getByRole("dialog", { name: "Print preflight" });
    await review.getByText(/This output is not approved/).waitFor();
    await review.getByRole("button", { name: "Cancel" }).click();
    await command(page, "Undo");
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    await command(page, "Use CMYK for PDFs");
    await page.getByText(/This output is not approved/).waitFor();
    await command(page, "Use CMYK for PDFs");
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    await command(page, "New Tab");
    await openFile(page, "Open Label…", path);
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    await command(page, "Artwork approval…");
    await page.getByRole("dialog", { name: "Artwork approval", exact: true })
      .getByRole("button", { name: "Remove approval" }).click();
    const unapproved = await harness.download(page, "Save Label As…");
    expect(readLabel(unapproved.bytes).approval).toBeUndefined();
    expect(valueText(readLabel(unapproved.bytes).values.name)).toBe(name);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it.each([false, true])("distinguishes magenta artwork from an ink-only change (separate mask: %s)", async pair => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    // The same magenta process art covers both pages. Removing the white
    // (knockout) mask changes only ink coverage, from none to a full flood.
    const raster = new PNG({ width: 2480, height: 1560 });
    raster.data.fill(255);
    const mask = { name: "blank.png", bytes: PNG.sync.write(raster) };
    for (let i = 1; i < raster.data.length; i += 4) raster.data[i] = 0;
    const texture = { name: "magenta.png", bytes: PNG.sync.write(raster) };
    const master = { ...starterMaster(), id: `ink-${pair}`, name: "Separation test" };
    const path = join(harness.directory, `${master.id}.master`);
    writeFileSync(path, packMaster(master, { texture, mask }));
    await openFile(page, "Open Master…", path);
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(master.name);
    if (pair) {
      await command(page, "Settings…");
      await page.getByRole("button", { name: "Art + mask", exact: true }).click();
      await page.keyboard.press("Escape");
    }
    const proof = await approve(page);
    await page.getByRole("button", { name: "Metallic mask: enabled" }).click();
    await page.getByText(/This output is not approved/).waitFor();
    await command(page, "Artwork approval…");
    const dialog = page.getByRole("dialog", { name: "Artwork approval", exact: true });
    const [pick] = await Promise.all([page.waitForEvent("filechooser"), dialog.getByRole("button", { name: "Compare saved proof…" }).click()]);
    await pick.setFiles(await proof.path());
    const sample = (name: string) => dialog.getByRole("img", { name, exact: true }).evaluate(element =>
      Array.from((element as HTMLCanvasElement).getContext("2d")!.getImageData(12, 12, 1, 1).data));
    for (const side of ["Approved proof", "Current output"]) {
      expect(await sample(`Art PDF: ${side}`)).toEqual([255, 0, 255, 255]);
    }
    const current = dialog.getByRole("region", { name: "Art PDF: Current output", exact: true });
    const placement = (side: string) => dialog.getByRole("img", { name: `Art PDF: ${side}`, exact: true }).evaluate(canvas => {
      const bounds = canvas.getBoundingClientRect();
      const viewport = canvas.closest('[role="region"]')!.getBoundingClientRect();
      return [Math.round(bounds.width), Math.round(bounds.left - viewport.left)];
    });
    const [fit] = await placement("Current output");
    await current.press("+");
    await current.press("ArrowRight");
    const [zoomed, moved] = await placement("Current output");
    expect(zoomed).toBeGreaterThan(fit);
    expect(moved).toBeLessThan((fit - zoomed) / 2);
    expect(await placement("Approved proof")).toEqual([zoomed, moved]);
    await current.press("Home");
    expect((await placement("Approved proof"))[0]).toBe(fit);
    const ink = pair ? "Mask PDF" : "White Ink content";
    // The default combined difference must also see a change behind the
    // process color. A comparison of the process renders alone misses it.
    await dialog.getByText(/^Changed region:/).first().waitFor();
    if (!pair) await dialog.getByRole("button", { name: ink, exact: true }).click();
    expect(await sample(`${ink}: Approved proof`)).toEqual([255, 255, 255, 255]);
    const [red, green, blue, alpha] = await sample(`${ink}: Current output`);
    expect(alpha).toBe(255);
    expect(blue).toBeGreaterThan(100);
    if (pair) expect(red).toBeLessThan(50);
    else {
      expect(red).toBeGreaterThan(160);
      expect(green).toBeLessThan(100);
    }
    await dialog.getByRole("button", { name: "Wipe", exact: true }).click();
    const divider = dialog.getByRole("slider", { name: `${ink}: Wipe position` });
    await divider.press("End");
    expect(await divider.getAttribute("aria-valuetext")).toContain("Approved proof 100%");
    await divider.press("Home");
    expect(await divider.getAttribute("aria-valuetext")).toContain("Current output 100%");
    await page.keyboard.press("Escape");
    await page.getByText(/This output is not approved/).waitFor();
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("prints unsaved content from both active and hidden tabs into separate batch folders", async () => {
  const { context, errors } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", "BLUEBERRY");
    await command(page, "New Tab");
    await expect.poll(() => page.getByRole("tab").count()).toBe(2);
    await fillLayer(page, "name", "JUNIPER");
    await command(page, "Batch export…");
    const dialog = page.getByRole("dialog", { name: "Batch PDF export", exact: true });
    await dialog.getByRole("button", { name: "Check selected labels" }).click();
    const files = await printBatch(page);
    const paths = Object.keys(files);
    expect(paths).toHaveLength(2);
    expect(new Set(paths.map(path => path.split("/")[0])).size).toBe(2);
    const printed = await Promise.all(paths.map(async path => pdfText(await PDFDocument.load(files[path]))));
    expect(printed).toEqual(expect.arrayContaining([expect.stringContaining("BLUEBERRY"), expect.stringContaining("JUNIPER")]));
    expect(printed.every(text => !text.includes("BLUEBERRY") || !text.includes("JUNIPER"))).toBe(true);
    await page.keyboard.press("Escape");
    await expectLayer(page, "name", "JUNIPER");
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("keeps the original approval through portable import, comparison and a crash; batch prints only the reviewed edit", async () => {
  const sender = await harness.context();
  const proofPath = join(harness.directory, "handoff-proof.zip");
  let project;
  try {
    const page = await harness.open(sender.context);
    await fillLayer(page, "name", name);
    await (await approve(page)).saveAs(proofPath);
    project = await harness.download(page, "Export portable project…");
    expect(sender.errors).toEqual([]);
  } finally { await sender.context.close(); }
  const contents = unzipSync(project.bytes);
  const archived = readLabel(contents[Object.keys(contents).find(path => path.endsWith(".label"))!]);
  expect(archived.approval).toBeDefined();

  const { context, errors, external } = await harness.context();
  try {
    let page = await harness.open(context);
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), command(page, "Open portable project…")]);
    await chooser.setFiles(project.path);
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    const changed = "DRY HOPPED";
    await fillLayer(page, "name", changed);
    await page.getByText(/This output is not approved/).waitFor();
    await command(page, "Artwork approval…");
    const proof = page.getByRole("dialog", { name: "Artwork approval", exact: true });
    const [pick] = await Promise.all([page.waitForEvent("filechooser"), proof.getByRole("button", { name: "Compare saved proof…" }).click()]);
    await pick.setFiles(proofPath);
    const overlay = proof.getByRole("img", { name: "Art PDF: Highlighted differences" });
    await overlay.waitFor();
    // Bare paper must remain white, not the opaque magenta White Ink alternate.
    const paper = await proof.getByRole("img", { name: "Art PDF: Approved proof" }).evaluate(canvas =>
      Array.from((canvas as HTMLCanvasElement).getContext("2d")!.getImageData(5, 5, 1, 1).data));
    expect(paper).toEqual([255, 255, 255, 255]);
    // Only the name near the bottom centre changed. A blank overlay or
    // wholesale page mismatch must not pass just because three previews exist.
    const region = await proof.getByText(/^Changed region:/).innerText();
    const bounds = region.match(/\d+/g)?.map(Number);
    const [width, height] = await overlay.evaluate(canvas => {
      const { width, height } = canvas as HTMLCanvasElement;
      return [width, height];
    });
    expect(bounds).toHaveLength(4);
    const [left, right, top, bottom] = bounds!;
    expect(left).toBeGreaterThan(width * 0.2);
    expect(right).toBeLessThan(width * 0.8);
    expect(top).toBeGreaterThan(height * 0.7);
    expect(bottom).toBeLessThan(height);
    await page.keyboard.press("Escape");
    await proof.waitFor({ state: "hidden" });

    await expect.poll(async () => (await recoverySnapshots(page)).some(snapshot => {
      const label = readLabel(new Uint8Array(snapshot.bytes));
      return valueText(label.values.name) === changed && label.approval?.artwork === archived.approval?.artwork;
    }), { timeout: 10_000 }).toBe(true);
    page = await restartAfterCrash(page);
    const recovery = page.getByRole("dialog", { name: "Restore unsaved changes?" });
    await recovery.getByRole("button", { name: "Restore", exact: true }).click();
    await recovery.waitFor({ state: "hidden" });
    await page.getByText(/This output is not approved/).waitFor();
    await command(page, "Batch export…");
    const batch = page.getByRole("dialog", { name: "Batch PDF export", exact: true });
    await batch.getByRole("button", { name: "Check selected labels" }).click();
    await batch.getByText(/This output is not approved/).waitFor();
    expect(await batch.getByRole("button", { name: "Build batch ZIP" }).isDisabled()).toBe(true);
    await batch.getByText(/I reviewed the warnings/).click();
    const files = Object.values(await printBatch(page));
    expect(files).toHaveLength(1);
    const printed = pdfText(await PDFDocument.load(files[0]));
    expect(printed).toContain(changed);
    expect(printed).not.toContain(name);
    await page.keyboard.press("Escape");
    const saved = readLabel((await harness.download(page, "Save Label As…")).bytes);
    expect(saved.approval).toEqual(archived.approval);
    expect(saved.masterId).not.toBe(archived.masterId);
    expect(valueText(saved.values.name)).toBe(changed);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 90_000);

it("compares linked files against a proposed master without changing private artwork, the draft or the saved files", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    const master = { ...starterMaster(), id: "shared-review", name: "Orchard" };
    const source = join(harness.directory, "shared-review.master");
    writeFileSync(source, packMaster(master, {}));
    await openFile(page, "Open Master…", source);
    await page.getByRole("combobox", { name: "Master", exact: true }).filter({ hasText: master.name }).waitFor();
    await fillLayer(page, "name", "SPRING IPA");
    await command(page, "Save Master…");
    const review = page.getByRole("dialog", { name: "Save Master", exact: true });
    await review.getByRole("checkbox").click();
    await review.getByRole("button", { name: "Show visual comparison" }).click();
    const raster = new PNG({ width: 10, height: 8 });
    for (let i = 0; i < raster.data.length; i += 4) raster.data.set([26, 100, 85, 255], i);
    const own = { texture: { name: "mint.png", bytes: PNG.sync.write(raster) } };
    const label = { formatVersion: 3 as const, masterId: master.id, enabledVariants: [], values: {} };
    async function compare(name: string, document: LabelFile) {
      const path = join(harness.directory, name);
      const bytes = packLabel(document, own);
      writeFileSync(path, bytes);
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), review.getByRole("button", { name: "Compare a .label file…" }).click()]);
      await picker.setFiles(path);
      await review.getByText(`Saved label: ${name}`, { exact: true }).waitFor();
      expect(readFileSync(path).equals(bytes)).toBe(true);
    }

    await compare("inherited.label", label);
    for (const side of ["Before", "After"]) {
      const color = await review.getByRole("img", { name: side, exact: true }).evaluate(node =>
        Array.from((node as HTMLCanvasElement).getContext("2d")!.getImageData(12, 12, 1, 1).data));
      expect(color).toEqual([26, 100, 85, 255]);
    }
    await review.getByText("Difference overlay", { exact: true }).click();
    await review.getByText(/^[1-9][0-9,]* changed pixels$/).waitFor();
    await compare("private.label", { ...label, values: { name: "CIDER" } });
    await review.getByText("Difference overlay", { exact: true }).click();
    await review.getByText("No pixel differences", { exact: true }).waitFor();
    await compare("unrelated.label", { ...label, masterId: "another-brewery" });
    await review.getByRole("alert").filter({ hasText: "different master" }).waitFor();
    expect(await review.getByRole("img").count()).toBe(0);
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await review.waitFor({ state: "hidden" });
    expect(await page.getByRole("tab").count()).toBe(1);
    await expectLayer(page, "name", "SPRING IPA");
    expect(unpackMaster(readFileSync(source)).master).toEqual(master);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("restores a master revision only on request and navigates the change without losing local values or proof status", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    const master = { ...starterMaster(), id: "operator-revisions", name: "Orchard" };
    const field = master.layers.find(layer => layer.id === "name")!;
    if (field.kind !== "text") throw new Error("Expected a name field");
    field.lines[0].text = "FIRST PRESS";
    const source = join(harness.directory, "Orchard.master");
    writeFileSync(source, packMaster(master, {}));
    await openFile(page, "Open Master…", source);
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain(master.name);
    await fillLayer(page, "name", "SECOND PRESS");
    await command(page, "Save Master…");
    const save = page.getByRole("dialog", { name: "Save Master", exact: true });
    await save.getByText("Label-only changes kept on this label: 1", { exact: true }).waitFor();
    await save.getByRole("checkbox").click();
    await save.getByText("Label-only changes kept on this label: 0", { exact: true }).waitFor();
    const [promoted] = await Promise.all([page.waitForEvent("download"), save.getByRole("button", { name: "Save Master", exact: true }).click()]);
    await save.waitFor({ state: "hidden" });
    expect(unpackMaster(readFileSync(await promoted.path())).master.layers.find(layer => layer.id === "name"))
      .toMatchObject({ lines: [{ text: "SECOND PRESS" }] });
    await fillLayer(page, "abv", "6.5");
    await approve(page);
    await command(page, "Master Library…");
    await page.getByRole("button", { name: "Revision history", exact: true }).click();
    await page.getByRole("button", { name: "Restore revision…", exact: true }).click();
    const [restored] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Replace master" }).click()]);
    expect(unpackMaster(readFileSync(await restored.path())).master).toEqual(master);
    await page.getByText(/Master restored\. Review the update/).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Review update", exact: true }).waitFor();
    await expectLayer(page, "name", "SECOND PRESS");
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Review update", exact: true }).click();
    await page.getByRole("button", { name: "Apply update", exact: true }).click();
    await page.getByText(/This output is not approved/).waitFor();
    await expectLayer(page, "name", "FIRST PRESS");

    await command(page, "Edit history…");
    const history = page.getByRole("dialog", { name: "Edit history", exact: true });
    const states = history.getByRole("listitem").getByRole("button");
    await states.filter({ hasText: "Changed artwork approval" }).click();
    await page.keyboard.press("Escape");
    await page.getByText("Matches approved artwork", { exact: true }).waitFor();
    await expectLayer(page, "name", "SECOND PRESS");
    await expectLayer(page, "abv", "6.5");
    await command(page, "Edit history…");
    await states.last().click();
    await page.keyboard.press("Escape");
    await page.getByText(/This output is not approved/).waitFor();
    await expectLayer(page, "name", "FIRST PRESS");
    await expectLayer(page, "abv", "6.5");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 90_000);

it("prints valid folder siblings without printing a damaged label or touching the open draft", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    await fillLayer(page, "name", "SAVED DRAFT");
    const files = unzipSync((await harness.download(page, "Export portable project…")).bytes);
    const folder = join(harness.directory, "Print queue");
    mkdirSync(folder);
    for (const [path, bytes] of Object.entries(files)) {
      if (/\.(label|master)$/.test(path)) writeFileSync(join(folder, path), bytes);
    }
    const damaged = join(folder, "damaged.label");
    writeFileSync(damaged, "not an archive");
    await fillLayer(page, "name", "UNSAVED DRAFT");
    await command(page, "Batch export…");
    const batch = page.getByRole("dialog", { name: "Batch PDF export", exact: true });
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), batch.getByRole("button", { name: "Choose label folder…" }).click()]);
    await chooser.setFiles(folder);
    await batch.getByText("damaged.label", { exact: true }).waitFor();
    await batch.getByRole("button", { name: "Check selected labels" }).click();
    const invalid = batch.getByRole("listitem").filter({ hasText: "damaged.label" });
    await expect.poll(() => invalid.innerText()).toMatch(/corrupt|invalid|damaged|zip|not a|could not|cannot|unreadable/i);
    const output = Object.values(await printBatch(page));
    expect(output).toHaveLength(1);
    const printed = pdfText(await PDFDocument.load(output[0]));
    expect(printed).toContain("SAVED DRAFT");
    expect(printed).not.toContain("UNSAVED DRAFT");
    expect(readFileSync(damaged, "utf8")).toBe("not an archive");
    await page.keyboard.press("Escape");
    expect(await page.getByRole("tab").count()).toBe(1);
    await expectLayer(page, "name", "UNSAVED DRAFT");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("recovers an actual renderer crash through the recovery UI and protects a cancelled discard", async () => {
  const { context, errors, external } = await harness.context();
  try {
    let page = await harness.open(context);
    await fillLayer(page, "name", name);
    await fillLayer(page, "abv", "5.8");
    // Wait for the application's real debounce and committed IDB transaction.
    // This is read-only observation, never seeding a recovery record.
    await expect.poll(async () => (await recoverySnapshots(page)).some(snapshot => {
      const label = readLabel(new Uint8Array(snapshot.bytes));
      return valueText(label.values.name) === name && valueText(label.values.abv) === "5.8";
    }), { timeout: 10_000 }).toBe(true);

    page = await restartAfterCrash(page);
    const recovery = page.getByRole("dialog", { name: "Restore unsaved changes?", exact: true });
    await expect.poll(() => recovery.textContent()).toContain("operator-42.label");
    await recovery.getByRole("button", { name: "Discard", exact: true }).click();
    const discard = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
    await expect.poll(() => discard.textContent()).toContain("This cannot be undone.");
    await discard.getByRole("button", { name: "Cancel", exact: true }).click();
    await discard.waitFor({ state: "hidden" });
    await recovery.waitFor({ state: "visible" });
    await recovery.getByRole("button", { name: "Restore", exact: true }).click();
    await recovery.waitFor({ state: "hidden" });
    await expectLayer(page, "name", name);
    await expectLayer(page, "abv", "5.8");
    await expect.poll(() => page.getByRole("tab", { selected: true }).getAttribute("aria-label")).toMatch(/\(unsaved changes\)$/);
    const saved = await harness.download(page, "Save Label");
    const recovered = readLabel(saved.bytes);
    expect(valueText(recovered.values.name)).toBe(name);
    expect(valueText(recovered.values.abv)).toBe("5.8");
    await page.reload();
    await expect.poll(() => page.getByRole("combobox", { name: "Master", exact: true }).textContent()).toContain("Starter");
    await recovery.waitFor({ state: "hidden" });
    await openFile(page, "Open Label…", saved.path);
    await expectLayer(page, "name", name);
    await expectLayer(page, "abv", "5.8");
    expect(readLabel((await harness.download(page, "Save Label As…")).bytes)).toEqual(recovered);
    const printed = pdfText(await PDFDocument.load((await harness.download(page, "Export PDF")).bytes));
    expect(printed).toContain(name);
    expect(printed).toContain("5.8% alc by vol");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it("edits the shared design and a variant without baking in private label content or changing the active version", async () => {
  const { context, errors, external } = await harness.context();
  try {
    const page = await harness.open(context);
    const label: LabelFile = {
      formatVersion: 3, masterId: starterMaster().id, enabledVariants: [],
      values: { name: "PRIVATE DRAFT" }, overrides: { name: { name: "Private field", x: 187 } },
    };
    const file = join(harness.directory, "private.label");
    writeFileSync(file, packLabel(label, {}));
    await openFile(page, "Open Label…", file);
    await page.getByText("Private field", { exact: true }).first().waitFor();
    const original = readLabel((await harness.download(page, "Save Label As…")).bytes);
    await command(page, "Edit Master…");
    const designer = page.getByRole("dialog", { name: "Master design", exact: true });
    const selectLayer = async (name: string) => {
      await designer.getByRole("combobox", { name: "Master layer" }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    await selectLayer("Name");
    const field = designer.getByRole("textbox", { name: "Default text", exact: true });
    expect(await field.innerText()).not.toContain("PRIVATE");
    expect(await designer.getByRole("textbox", { name: "Layer name" }).count()).toBe(0);
    await field.fill("BREWERY DEFAULT");
    const canvasName = designer.getByRole("button", { name: "Name", exact: true });
    const box = await canvasName.boundingBox();
    if (!box) throw new Error("No selectable artwork for the master name field");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2);
    await page.mouse.up();
    await designer.getByRole("button", { name: "Undo", exact: true }).click();
    expect(await field.innerText()).toContain("BREWERY DEFAULT");
    await designer.getByRole("button", { name: "Redo", exact: true }).click();
    await designer.getByRole("button", { name: "New Variant" }).click();
    await designer.getByRole("textbox", { name: "Variant name" }).fill("Seasonal");
    await field.fill("SEASONAL DEFAULT");
    await designer.getByRole("button", { name: "Save Master…", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Save Master", exact: true });
    expect(await review.getByRole("region", { name: "Changes to review" }).innerText()).not.toContain("PRIVATE DRAFT");
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await command(page, "Edit Master…");
    await selectLayer("Name");
    expect(await field.innerText()).toContain("BREWERY DEFAULT");
    await designer.getByRole("combobox", { name: "Master version" }).click();
    await page.getByRole("option", { name: "Seasonal", exact: true }).click();
    expect(await field.innerText()).toContain("SEASONAL DEFAULT");
    await designer.getByRole("button", { name: "Save Master…", exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent("download"),
      review.getByRole("button", { name: "Save Master", exact: true }).click()]);
    const { master } = unpackMaster(readFileSync(await download.path()));
    const base = master.layers.find(l => l.id === "name");
    expect(base).toMatchObject({ name: "Name", lines: [{ text: "BREWERY DEFAULT" }] });
    expect(base!.x).toBeGreaterThan(starterMaster().layers.find(l => l.id === "name")!.x);
    expect(master.variants).toMatchObject([{ name: "Seasonal", layers: { name: { lines: [{ text: "SEASONAL DEFAULT" }] } } }]);
    expect(JSON.stringify(master)).not.toMatch(/PRIVATE DRAFT|Private field/);
    // A browser download records its bare master filename after the library
    // write. No label content or approval may change with that new hint.
    await page.getByText(`Saved ${download.suggestedFilename()}`, { exact: true }).waitFor();
    const after = readLabel((await harness.download(page, "Save Label As…")).bytes);
    expect(after).toEqual({ ...original, masterHint: download.suggestedFilename() });
    expect(readLabel(readFileSync(file))).toEqual(label);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally { await context.close(); }
}, 45_000);
