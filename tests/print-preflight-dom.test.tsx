// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { usePrintPreflight, type PrintPreflightController } from "../src/components/PrintPreflight";
import type { Layer } from "../src/model/layers";
import type { PrintPreflightIssue } from "../src/printPreflight";

const layers: Layer[] = [{
  id: "art", name: "Front artwork", kind: "image", asset: "missing", enabled: true,
  anchor: "left", x: 20, y: 20, w: 72, style: { fill: "#000000", layer: "white" },
}];
const missing: PrintPreflightIssue = { code: "missing-artwork", severity: "error", layerIds: ["art"], assetId: "missing" };
const small: PrintPreflightIssue = { code: "small-text", severity: "advisory", layerIds: ["art"], sizePt: 5, minimumPt: 6 };
let root: Root;
let host: HTMLDivElement;
let api: PrintPreflightController;
function Probe({ active = true, errors = {}, revision }: { active?: boolean; errors?: Record<string, string>; revision?: object }) {
  api = usePrintPreflight(active, () => {}, errors, undefined,
    revision ? { layers, revision, apply: () => { throw new Error("No correction was approved"); } } : undefined);
  return api.dialog;
}
function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(entry => entry.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
function inspect(issues: PrintPreflightIssue[], standalone = false, approvalWarning?: string) {
  let result!: Promise<boolean>;
  act(() => { result = api.inspect({ issues, layers, standalone, approvalWarning }); });
  return result;
}
beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("separates blocking missing artwork from recommendations and cannot export incomplete artwork", async () => {
  const result = inspect([missing, small]);
  const blocking = document.querySelector('section[aria-label="Blocking errors"]')!;
  const recommendations = document.querySelector('section[aria-label="Recommendations"]')!;
  expect(blocking.textContent).toContain("Missing artwork. Attach the image or turn this layer off.");
  expect(recommendations.textContent).toContain("Text is 5.00 pt. Check readability below 6 pt.");
  // The same layer can have multiple issues. Tabbing to each Show layer
  // action must announce its own reason, not just the repeated layer name.
  const description = (section: Element) =>
    document.getElementById(section.querySelector("button")!.getAttribute("aria-describedby")!)?.textContent;
  expect(description(blocking)).toContain("Missing artwork");
  expect(description(recommendations)).toContain("Text is 5.00 pt");
  expect(button("Export anyway").disabled).toBe(true);
  await act(async () => button("Export anyway").click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => button("Cancel").click());
  expect(await result).toBe(false);
});

it("shows a layer's validation error once rather than repeating its missing-artwork error", async () => {
  await act(async () => root.render(createElement(Probe, { errors: { art: "Attach the missing front artwork." } })));
  const result = inspect([missing]);
  const blocking = document.querySelector('section[aria-label="Blocking errors"]')!;
  expect([...blocking.querySelectorAll("li")].map(row => row.textContent)).toEqual([
    "Front artworkAttach the missing front artwork.Show layer",
  ]);
  expect(blocking.querySelector("button")?.getAttribute("aria-label")).toBe("Show layer: Front artwork");
  await act(async () => button("Cancel").click());
  expect(await result).toBe(false);
});

it("allows recommendations and an outdated approval to be explicitly accepted", async () => {
  const result = inspect([small], false, "Approval is outdated");
  expect(document.querySelector('section[aria-label="Blocking errors"]')).toBeNull();
  expect(document.body.textContent).toContain("Recommendations do not block export.");
  expect(document.querySelector('section[aria-label="Recommendations"] [role="alert"]')?.textContent).toBe("Approval is outdated");
  expect(button("Export anyway").disabled).toBe(false);
  await act(async () => button("Export anyway").click());
  expect(await result).toBe(true);
});

it("explains the different next steps for document bleed and image coverage without blocking export", async () => {
  const result = inspect([
    { code: "insufficient-bleed", severity: "advisory", layerIds: [], source: "document", availablePt: 0, requiredPt: 4.56 },
    { code: "insufficient-bleed", severity: "advisory", layerIds: ["art"], source: "artwork", edge: "left", availablePt: 2, requiredPt: 4.56 },
  ]);
  const rows = [...document.querySelectorAll("li")];
  expect(rows[0].textContent).toContain("Open Settings and increase bleed to at least 4.56 pt");
  expect(rows[0].querySelector("button")).toBeNull();
  expect(rows[1].textContent).toContain("Left: Artwork covers 2.00 pt of bleed. Extend this image past the trim to cover 4.56 pt.");
  expect(button("Export anyway").disabled).toBe(false);
  await act(async () => button("Cancel").click());
  expect(await result).toBe(false);
});

it("shows a clean standalone result without offering an export and releases it on tab deactivation", async () => {
  const result = inspect([], true);
  expect(document.body.textContent).toContain("No issues found in the checked artwork. Confirm press requirements with your printer.");
  expect([...document.querySelectorAll("button")].some(entry => entry.textContent === "Export anyway")).toBe(false);
  await act(async () => root.render(createElement(Probe, { active: false })));
  expect(await result).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.render(createElement(Probe)));
  const next = inspect([], true);
  await act(async () => button("Close").click());
  expect(await next).toBe(false);
});

it("cancels a frozen export review when this document changes and rejects another label's snapshot", async () => {
  const revision = {};
  await act(async () => root.render(createElement(Probe, { revision })));
  const result = inspect([small]);
  await act(async () => root.render(createElement(Probe, { revision: {} })));
  expect(await result).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  let stale!: Promise<boolean>;
  act(() => { stale = api.inspect({ issues: [small], layers: [...layers], standalone: false }); });
  expect(await stale).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("cancels an earlier review when another inspection replaces it", async () => {
  const first = inspect([missing]);
  const second = inspect([small]);
  expect(await first).toBe(false);
  expect(document.body.textContent).not.toContain("Missing artwork.");
  await act(async () => button("Export anyway").click());
  expect(await second).toBe(true);
});
