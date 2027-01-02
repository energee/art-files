// @vitest-environment happy-dom
import { act, createElement } from "react";
import { strToU8, zipSync } from "fflate";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MasterLibrary } from "../src/components/MasterLibrary";
import { starterMaster } from "../src/model/starterLayers";
import type { LabelFile, Master } from "../src/model/layers";
import type { ResolvedMaster } from "../src/masters";
import { inspectMasterHealthBytes } from "../src/masterHealth";
import { rememberHealthRepairSource } from "../src/masterRepairSources";
import { packMaster, unpackMaster } from "../src/model/files";

const api = vi.hoisted(() => ({
  inspect: vi.fn(), remove: vi.fn(), duplicate: vi.fn(), locate: vi.fn(), locateFile: vi.fn(), rename: vi.fn(),
  healthKnown: vi.fn(), healthChoose: vi.fn(), healthFiles: vi.fn(),
  usageChoose: vi.fn(), usageScan: vi.fn(),
}));
vi.mock("@/masters", () => ({ inspectLibraryMaster: api.inspect, removeFromLibrary: api.remove }));
vi.mock("@/masterLibraryFiles", () => ({ duplicateLibraryMaster: api.duplicate, locateLibraryMaster: api.locate, locateLibraryFile: api.locateFile, renameLibraryMaster: api.rename }));
vi.mock("@/components/MasterPreview", () => ({ MasterPreview: ({ master, alt, label }: { master: Master; alt: string; label?: LabelFile }) =>
  createElement("img", { alt, "data-master": master.name, "data-label": label && JSON.stringify(label) }) }));
vi.mock("@/masterUsageFiles", () => ({
  chooseUsageFolder: api.usageChoose, scanUsageFolder: api.usageScan,
  reviewUsageRepair: vi.fn(), saveUsageRepair: vi.fn(),
}));
vi.mock("@/masterHealthFiles", () => ({
  inspectKnownMasterHealth: api.healthKnown, chooseMasterHealthFiles: api.healthChoose, inspectMasterHealthFiles: api.healthFiles,
}));

let root: Root;
let host: HTMLDivElement;
const base = starterMaster();
const other: ResolvedMaster = { master: { ...base, id: "other-library", name: "Other" }, assets: {}, path: "/designs/other.master" };

beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  for (const mock of Object.values(api)) mock.mockReset();
  api.inspect.mockResolvedValue({ resolved: other, source: "file" });
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function render(overrides: Partial<React.ComponentProps<typeof MasterLibrary>> = {}) {
  const props = {
    open: true, current: base, currentAssets: {}, dirty: false,
    library: {
      [base.id]: { name: base.name, builtIn: true },
      [other.master.id]: { name: "Other", path: "/designs/other.master", inLibrary: true },
    },
    onClose: vi.fn(), onRefresh: vi.fn(), onChoose: vi.fn(), onSaved: vi.fn(),
    ...overrides,
  };
  act(() => root.render(createElement(MasterLibrary, props)));
  return props;
}
function button(text: string) {
  const result = [...document.querySelectorAll<HTMLButtonElement>("button")].find((element) => !element.closest("[hidden]") && element.textContent?.trim().startsWith(text));
  if (!result) throw new Error(`Missing button: ${text}`);
  return result;
}
async function click(text: string) { await act(async () => { button(text).click(); }); }
function type(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Master Library dialog", () => {
  it("matches separate name, location and ID terms without loading files and exposes the matched ID", async () => {
    const props = render({ library: {
      [base.id]: { name: base.name },
      [other.master.id]: { name: "Café Orchard", path: "/designs/autumn.master", inLibrary: true },
    } });
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!;
    type(search, "  CAFE   autumn  library ");
    const results = document.querySelector('[aria-label="Masters"]')!;
    expect(results.textContent).toContain("Café Orchard");
    expect(results.textContent).toContain("Master ID: other-library");
    expect(results.textContent).not.toContain("Starter");
    expect(document.body.textContent).toContain("1 of 2 masters");
    expect(document.body.textContent).toContain("The selected master is outside these search results.");
    expect(document.querySelector('img[data-master="Starter"]')).not.toBeNull();
    expect(api.inspect).not.toHaveBeenCalled();
    await click("Café Orchard");
    expect(search.value).toBe("  CAFE   autumn  library ");
    expect(document.querySelector('[aria-label="Masters"] button[aria-pressed="true"]')?.textContent).toContain("Café Orchard");
    await click("Clear search");
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(document.querySelector('[aria-label="Masters"] button[aria-pressed="true"]')?.textContent).toContain("Café Orchard");
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("recovers an excluded selection without replacing it when a query has no matches", async () => {
    render();
    await click("Other");
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!;
    type(search, "nothing matches");
    expect(document.body.textContent).toContain("No masters match your search.");
    expect(document.querySelector('img[data-master="Other"]')).not.toBeNull();
    await click("Show selected master");
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(document.querySelector('[aria-label="Masters"] button[aria-pressed="true"]')?.textContent).toContain("Other");
  });

  it("previews shared variants without label-only values and preserves the preview when visiting usage", async () => {
    const current = { ...base, physical: { ...base.physical, labelWidthIn: 8.123456, labelHeightIn: 4, bleedIn: 0.125 },
      variants: [{ id: "seasonal", name: "Seasonal artwork", layers: {} }] };
    const props = render({ current });
    expect(document.body.textContent).toContain("8.123 × 4 in; 0.125 in bleed");
    expect(document.body.textContent).toContain(`Layers: ${current.layers.length} · Variants: 1`);
    const selector = document.querySelector<HTMLButtonElement>('[aria-label="Preview document"]')!;
    await act(async () => selector.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) => element.textContent === "Seasonal artwork")!;
    await act(async () => option.click());
    const label = JSON.parse(document.querySelector('img[data-master="Starter"]')!.getAttribute("data-label")!);
    expect(label).toEqual({ formatVersion: 3, masterId: current.id, values: {}, enabledVariants: ["seasonal"] });
    await click("Master usage…");
    await click("Back");
    expect(selector.textContent).toContain("Seasonal artwork");
    expect(document.querySelector('img[data-master="Starter"]')!.getAttribute("data-label")).toBe(JSON.stringify(label));
    await click("Other");
    expect(document.querySelector('img[data-master="Other"]')!.getAttribute("data-label")).toBeNull();
    expect(props.onSaved).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("preserves the usage snapshot, query and scope while moving between workspace sections", async () => {
    api.usageChoose.mockResolvedValue("/chosen");
    api.usageScan.mockResolvedValue({
      root: "/chosen", native: true, complete: true, issues: [],
      files: [
        { path: "other.master", kind: "master", id: other.master.id, name: "Other" },
        { path: "first.label", kind: "label", id: other.master.id, hint: "other.master" },
        { path: "second.label", kind: "label", id: other.master.id, hint: "other.master" },
      ],
    });
    const props = render();
    await click("Other");
    await click("Master usage…");
    await click("Choose usage folder");
    await click("Selected master");
    const query = document.querySelector<HTMLInputElement>('input[aria-label="Search usage paths, names or IDs"]')!;
    type(query, "first.label");
    const results = document.querySelector('[aria-label="Usage by master ID"]')!;
    expect(results.textContent).toContain("first.label");
    expect(results.textContent).not.toContain("second.label");
    await click("Back");
    expect(query.closest("section[hidden]")).not.toBeNull();
    await click("Master usage…");
    expect(document.querySelector('[aria-label="Usage by master ID"]')).toBe(results);
    expect(query.value).toBe("first.label");
    expect(button("Selected master").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Master usage"]'));
    expect(api.usageScan).toHaveBeenCalledOnce();
    await click("Master health");
    await click("Master usage…");
    expect(results.textContent).toContain("first.label");
    expect(api.usageChoose).toHaveBeenCalledOnce();
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it("moves through matching masters by keyboard without changing selection until activated", async () => {
    const props = render();
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Masters"] button')];
    act(() => {
      rows[0].focus();
      rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[1]);
    expect(rows[0].getAttribute("aria-pressed")).toBe("true");
    expect(api.inspect).not.toHaveBeenCalled();
    act(() => { rows[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
    expect(document.activeElement).toBe(rows[0]);
    act(() => { rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(document.activeElement).toBe(rows[1]);
    await act(async () => rows[1].click());
    expect(rows[1].getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('img[data-master="Other"]')).not.toBeNull();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("keeps the selected context and unfinished name when navigating usage and health", async () => {
    const props = render();
    await click("Other");
    const name = document.querySelector<HTMLInputElement>("form input")!;
    type(name, "Unfinished name");
    const context = document.querySelector('[role="region"][aria-label="Selected master"]')!;
    expect(context.textContent).toContain("Other");
    expect(context.textContent).toContain("/designs/other.master");
    await click("Master usage…");
    expect(context.textContent).toContain("other-library");
    expect(document.querySelector('nav button[aria-current="page"]')?.textContent).toBe("Master usage…");
    await click("Master health");
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Master health"]'));
    expect(name.value).toBe("Unfinished name");
    expect(document.querySelector('nav button[aria-current="page"]')?.textContent).toBe("Master details");
    expect(api.rename).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it("enlarges artwork in place and lets Escape fit it without leaving the workspace", async () => {
    const props = { onClose: vi.fn() };
    await act(async () => { render(props); });
    const dialog = document.querySelector('[role="dialog"]');
    await click("Enlarge artwork");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const artwork = document.activeElement!;
    expect(artwork.getAttribute("aria-label")).toBe("Preview of Starter");
    await act(async () => { artwork.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(document.activeElement).toBe(button("Enlarge artwork"));
    expect(props.onClose).not.toHaveBeenCalled();
    await click("Enlarge artwork");
    await click("Other");
    expect(button("Enlarge artwork").getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('img[data-master="Other"]')).not.toBeNull();
  });

  it("aborts usage on Back and releases busy navigation even if the scan settles later", async () => {
    let finish!: (value: { root: string; files: []; issues: []; complete: boolean; native: boolean }) => void;
    api.usageChoose.mockResolvedValue("/chosen");
    api.usageScan.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const props = render();
    await click("Master usage…");
    await click("Choose usage folder");
    expect(button("Master details").disabled).toBe(true);
    const signal = api.usageScan.mock.calls[0][1] as AbortSignal;
    await click("Back");
    expect(signal.aborted).toBe(true);
    expect(button("Master details").disabled).toBe(false);
    expect(button("Revision history").disabled).toBe(false);
    await act(async () => { finish({ root: "/chosen", files: [], issues: [], complete: true, native: true }); });
    expect(document.querySelector('section[aria-label="Master usage"]:not([hidden])')).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("shows current contents without resolving rows and searches full file locations", async () => {
    render();
    expect(document.querySelector('img[data-master="Starter"]')).not.toBeNull();
    expect(api.inspect).not.toHaveBeenCalled();
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!;
    type(search, "/designs/");
    const rows = document.querySelector('[role="group"][aria-label="Masters"]')!;
    expect(rows.textContent).toContain("Other");
    expect(rows.textContent).not.toContain("Starter");
    expect(api.inspect).not.toHaveBeenCalled();
    await click("Other");
    expect(document.querySelector('img[data-master="Other"]')).not.toBeNull();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("opens usage inside the workspace and returns to the selected master without stacking dialogs", async () => {
    const props = render();
    await click("Other");
    const dialog = document.querySelector('[role="dialog"]');
    await click("Master usage…");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(button("Choose usage folder").disabled).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Master usage"]'));
    await click("Back");
    expect(document.activeElement).toBe(button("Master usage…"));
    expect(document.querySelector('[role="group"][aria-label="Masters"] button[aria-pressed="true"]')?.textContent).toContain("Other");
    expect(button("Use this master").disabled).toBe(false);
    await click("Master usage…");
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('section[aria-label="Master usage"]:not([hidden])')).toBeNull();
    expect(document.activeElement).toBe(button("Master usage…"));
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("shows only the selected master's embedded dependencies, never the previous master assets", async () => {
    const currentAssets = { texture: { name: "current-art.png", bytes: new Uint8Array([1]) } };
    const otherAssets = {
      customImages: { "other-logo": { name: "other-logo.svg", bytes: new Uint8Array([2]) } },
      fonts: {
        "imported:example": {
          family: "Other font",
          faces: {
            regular: { name: "regular.otf", bytes: new Uint8Array([3]) },
            semibold: { name: "semibold.otf", bytes: new Uint8Array([4]) },
            bold: { name: "bold.otf", bytes: new Uint8Array([5]) },
          },
        },
      },
    };
    api.inspect.mockResolvedValue({ resolved: { ...other, assets: otherAssets }, source: "file" });
    const props = render({ currentAssets });
    expect(document.body.textContent).toContain("current-art.png");
    await click("Other");
    expect(document.body.textContent).not.toContain("current-art.png");
    expect(document.body.textContent).toContain("other-logo.svg");
    expect(document.body.textContent).toContain("Other font");
    expect(document.body.textContent).toContain("regular.otf");
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it("rereads the selected file before asking the parent to switch", async () => {
    const props = render();
    await click("Other");
    const fresh = { ...other, master: { ...other.master, name: "New disk contents" } };
    api.inspect.mockResolvedValue({ resolved: fresh, source: "file" });
    await click("Use this master");
    expect(props.onChoose).toHaveBeenCalledWith(fresh);
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it("keeps missing rows and offers locate without switching or removing them", async () => {
    api.inspect.mockResolvedValue({ resolved: null, source: "missing" });
    const props = render();
    await click("Other");
    expect(document.body.textContent).toContain("Preview unavailable");
    expect(button("Use this master").disabled).toBe(true);
    expect(button("Locate file…").disabled).toBe(false);
    expect(api.remove).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("requires a dirty live master to review dependencies through Save Master As", async () => {
    const current = { ...base, id: "live-library", name: "Fresh unsaved contents" };
    const assets = { texture: { name: "live.png", bytes: new Uint8Array([1]) } };
    api.duplicate.mockResolvedValue(null);
    render({ current, currentAssets: assets, dirty: true, library: { [current.id]: { name: current.name, inLibrary: true, path: "/live.master" } } });
    expect(button("Save name").disabled).toBe(true);
    expect(button("Duplicate…").disabled).toBe(true);
    expect(document.body.textContent).toContain("Use Save Master As to review new artwork dependencies.");
    expect(api.duplicate).not.toHaveBeenCalled();
    expect(api.rename).not.toHaveBeenCalled();
  });

  it("persists a display rename and notifies without choosing the renamed master", async () => {
    const props = render();
    await click("Other");
    const nameInput = document.querySelector<HTMLInputElement>("form input")!;
    type(nameInput, "Renamed master");
    const renamed = { ...other, master: { ...other.master, name: "Renamed master" } };
    api.rename.mockResolvedValue(renamed);
    await act(async () => { nameInput.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(api.rename).toHaveBeenCalledWith(other.master.id, "Renamed master");
    expect(props.onSaved).toHaveBeenCalledWith(renamed);
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("reviews live contents without treating blank slots or unchecked duplicate scope as problems or proof of uniqueness", async () => {
    const props = render();
    await click("Check this master");
    const review = document.querySelector('[aria-label="Master health"]')!;
    expect(review.textContent).toContain("Live document: Starter");
    expect(review.textContent).toContain("Missing artwork");
    expect(review.textContent).toContain("No findings in checked data.");
    expect(review.textContent).toContain("Unavailable fonts");
    expect(review.textContent).toContain("Duplicate scope not checked");
    expect(review.textContent).not.toContain("No duplicate IDs");
    expect(props.onRefresh).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("names missing live artwork and removes stale findings after the live master changes", async () => {
    const current = starterMaster();
    const image = current.layers.find((layer) => layer.kind === "image")!;
    image.asset = "missing-texture";
    const props = render({ current });
    await click("Check this master");
    expect(document.body.textContent).toContain("missing artwork missing-texture");
    render({ ...props, current: starterMaster() });
    expect(document.body.textContent).not.toContain("missing artwork missing-texture");
  });

  it("keeps invalid library entries actionable with original health errors rather than a false healthy cache", async () => {
    api.inspect.mockResolvedValue({ resolved: null, source: "missing" });
    api.healthKnown.mockResolvedValue({
      location: "/designs/other.master", checked: [], findings: [{ category: "data", detail: "Invalid master file: master layer volume is bound to missing layer deleted" }],
    });
    render();
    await click("Other");
    await click("Check this master");
    expect(document.body.textContent).toContain("bound to missing layer deleted");
    expect(document.body.textContent).toContain("Not fully checked.");
    expect(button("Use this master").disabled).toBe(true);
    expect(button("Check files…").disabled).toBe(false);
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("recognizes duplicate selected files even when one fails normal Open and never registers them", async () => {
    const valid = await inspectMasterHealthBytes(zipSync({ "master.json": strToU8(JSON.stringify(base)) }), "/original.master");
    const invalid = await inspectMasterHealthBytes(zipSync({ "master.json": strToU8(JSON.stringify({ ...base, layers: "broken" })) }), "/copy.master");
    api.healthChoose.mockResolvedValue([valid, invalid]);
    const props = render();
    await click("Check files…");
    const review = document.querySelector('[aria-label="Master health"]')!;
    expect(review.textContent).toContain("Invalid master file: missing layers");
    expect(review.textContent).toContain(`Master ID ${base.id} occurs in distinct selected files:`);
    expect(review.textContent).toContain("/original.master");
    expect(review.textContent).toContain("/copy.master");
    expect(review.textContent).toContain("use Duplicate to create a new master ID");
    expect(review.textContent).toContain("No folders are scanned.");
    expect(props.onRefresh).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
  });

  it("accepts the multi-file browser input fallback and preserves unreadable-file details", async () => {
    api.healthChoose.mockResolvedValue(undefined);
    api.healthFiles.mockResolvedValue([{ location: "Selected file 1: inaccessible.master", checked: [], findings: [{ category: "data", detail: "Permission denied" }] }]);
    render();
    await click("Check files…");
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Check master files"]')!;
    const file = new File(["unreadable"], "inaccessible.master");
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(document.body.textContent).toContain("Permission denied");
    expect(document.body.textContent).toContain("Not fully checked.");
    expect(document.body.textContent).not.toContain("No duplicate IDs among these selected files.");
  });

  it("stages live font repairs, rechecks findings, preserves cancellation and saves only an independent copy", async () => {
    const current = starterMaster();
    current.fontFamily = "imported:unavailable";
    const props = render({ current });
    await click("Check this master");
    await click("Stage repairs…");
    expect(document.activeElement).toBe(document.querySelector('[aria-label="Staged repairs"]'));
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!.disabled).toBe(true);
    expect(button("Save repaired copy…").disabled).toBe(true);
    expect(button("Close").disabled).toBe(true);
    expect(button("Use this master").disabled).toBe(true);
    await click("Replace with Poppins");
    const panel = document.querySelector('[aria-label="Staged repairs"]')!;
    expect(panel.textContent).toContain("Replaced font imported:unavailable with Poppins");
    expect(panel.textContent).not.toContain("is unavailable");
    api.duplicate.mockResolvedValueOnce(null);
    await click("Save repaired copy…");
    expect(document.querySelector('[aria-label="Staged repairs"]')).not.toBeNull();
    expect(current.fontFamily).toBe("imported:unavailable");
    api.duplicate.mockImplementationOnce(async (source) => {
      const saved = unpackMaster(packMaster({ ...source.master, id: "repaired-copy" }, source.assets));
      return saved;
    });
    await click("Save repaired copy…");
    expect(api.duplicate).toHaveBeenCalledTimes(2);
    expect(api.duplicate.mock.calls[1][0].master.fontFamily).toBe("poppins");
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Repaired copy saved.");
    expect(document.querySelector('[aria-label="Staged repairs"]')).toBeNull();
  });

  it("repairs an explicitly checked archive that normal parsing refuses and discards without writing", async () => {
    const invalid = starterMaster();
    const text = invalid.layers.find((layer) => layer.kind === "text")!;
    text.binding = { to: "deleted", side: "bottom", gap: 0 };
    const bytes = zipSync({ "master.json": strToU8(JSON.stringify(invalid)) });
    expect(() => unpackMaster(bytes)).toThrow();
    const report = await inspectMasterHealthBytes(bytes, "/broken.master");
    await rememberHealthRepairSource(report, bytes, async () => bytes);
    api.healthChoose.mockResolvedValue([report]);
    const props = render();
    await click("Check files…");
    await click("Stage repairs…");
    await vi.waitFor(() => expect(button("Detach reference").disabled).toBe(false));
    await click("Detach reference");
    expect(button("Save repaired copy…").disabled).toBe(false);
    await click("Discard repairs");
    expect(api.duplicate).not.toHaveBeenCalled();
    expect(props.onChoose).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Staged repairs"]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Master health"]'));
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!.disabled).toBe(false);
    expect(button("Close").disabled).toBe(false);
    expect(text.binding?.to).toBe("deleted");
  });

  it("refuses a checked source changed before staging instead of repairing different bytes", async () => {
    const bytes = packMaster(base, {});
    let source = bytes;
    const report = await inspectMasterHealthBytes(bytes, "/checked.master");
    await rememberHealthRepairSource(report, bytes, async () => source);
    api.healthChoose.mockResolvedValue([report]);
    render();
    await click("Check files…");
    source = packMaster({ ...base, name: "Different disk data" }, {});
    await click("Stage repairs…");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("The checked file changed."));
    expect(document.querySelector('[aria-label="Staged repairs"]')).toBeNull();
    expect(api.duplicate).not.toHaveBeenCalled();
  });

  it("offers undo after removal without switching the current document", async () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    api.remove.mockResolvedValue(undo);
    const props = render();
    await click("Other");
    await click("Remove from library");
    expect(api.remove).toHaveBeenCalledWith(other.master.id);
    expect(document.body.textContent).toContain("The file stays where it is.");
    await click("Undo");
    expect(undo).toHaveBeenCalledOnce();
    expect(props.onChoose).not.toHaveBeenCalled();
  });
});
