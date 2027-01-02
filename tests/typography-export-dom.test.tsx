// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useExport } from "../src/useExport";
import { prepareBatchFile } from "../src/batchFileJob";
import { readImportedFont } from "../src/fontImport";
import { registerImportedFont } from "../src/fonts";
import { starterMaster } from "../src/model/starterLayers";
import { describePrintPreflightIssue } from "../src/components/PrintPreflight";
import type { TextLayer } from "../src/model/layers";
import type { BatchExportJob, BatchJobOptions } from "../src/batchExport";
import type { PrintPreflightIssue } from "../src/printPreflight";

it("uses identical typography recommendations for live exports, approvals and saved batch inputs", async () => {
  const files = ["Regular", "SemiBold", "Bold"].map(face => ({ name: `Poppins-${face}.ttf`,
    bytes: new Uint8Array(readFileSync(join(import.meta.dirname, "..", "src", "assets", "fonts", `Poppins-${face}.ttf`))) }));
  const imported = await readImportedFont(files);
  await registerImportedFont(imported.id, imported.font);
  const style = { fill: "#000000", layer: "white" } as const;
  const layer: TextLayer = { id: "copy", name: "Copy", kind: "text", enabled: true, x: 30, y: 30, anchor: "left",
    size: 10, align: "left", width: 8, leading: 0.5,
    lines: [{ ...style, text: "Unbreakable" }, { ...style, text: "ÉH" }], style };
  const master = { ...starterMaster(), layers: [layer], fontFamily: imported.id };
  const settings = { dpi: 600, bleedIn: master.physical.bleedIn, cmykPdf: false };
  let issues: PrintPreflightIssue[] = [];
  let api!: { checkPrint: () => Promise<void>; createBatchJob: (options?: BatchJobOptions) => BatchExportJob };
  function Probe() {
    api = useExport({ drawLayers: master.layers, family: imported.id, liveImages: {}, planAssets: () => ({}), pageArt: () => ({}),
      title: "Typography", exportBase: "Typography", exportAgain: () => {},
      inspect: async review => { issues = review.issues; return false; } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { await api.checkPrint(); });
    expect(issues.map(issue => issue.code)).toEqual(["text-wrap-overflow", "text-line-overlap"]);
    const expected = issues.map(issue => `Copy: ${describePrintPreflightIssue(issue)}`);
    let approval!: BatchExportJob;
    await act(async () => { approval = api.createBatchJob({ approving: true }); });
    try { expect(await approval.inspect()).toEqual(expected); }
    finally { await act(async () => approval.release()); }
    const batch = await prepareBatchFile({ label: { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} }, assets: {} },
      { master, assets: { fonts: { [imported.id]: imported.font } } }, settings, false, new AbortController().signal);
    expect(batch.warnings).toEqual(expected);
    expect(layer.width).toBe(8);
    expect(layer.leading).toBe(0.5);
  } finally { await act(async () => root.unmount()); }
});
