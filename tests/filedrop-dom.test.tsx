// filedrop-dom.test.tsx — AssetDropOverlay's window drag/drop listeners:
// claimed images route to texture/mask, unclaimed files are left alone (the
// #121 navigation guard lives in TabsShell — tabsshell-drop-dom.test.tsx),
// and field drops yield to the field. No @testing-library/react in this repo —
// mounted through react-dom/client + act, matching tests/rulers-dom.test.tsx.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AssetDropOverlay } from "../src/components/AssetDropOverlay";
import { FileDrop, FILE_DROP_ATTR } from "../src/components/FileDrop";
import type { ArtworkImport } from "../src/useDocumentArtwork";
import { setLanguage } from "../src/i18n";
import { fieldWell, fileDrag, label, pdf, png } from "./dom-drag";

let container: HTMLDivElement;
let root: Root;
const onTexture = vi.fn();
const onMask = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(createElement(AssetDropOverlay, { onTexture, onMask })); });
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  onTexture.mockReset();
  onMask.mockReset();
});

const overlay = () => document.querySelector("[data-asset-drop-overlay]");

describe("AssetDropOverlay window drops", () => {
  it("does not route or arm for unclaimed file types", () => {
    for (const f of [pdf, label]) {
      fileDrag("dragover", f);
      fileDrag("drop", f);
    }
    expect(onTexture).not.toHaveBeenCalled();
    expect(onMask).not.toHaveBeenCalled();
    expect(overlay()).toBeNull();
  });

  it("routes a claimed image", () => {
    expect(fileDrag("drop", png).defaultPrevented).toBe(true);
    expect(onTexture).toHaveBeenCalledWith(png);
  });

  it("stays up while WebKit's null-relatedTarget dragleave crosses elements (#122)", () => {
    // WebKit reports relatedTarget null on every dragleave, including moves
    // between elements inside the window. Only the last leave (depth 0) is
    // the pointer actually leaving the window.
    const inner = document.body.appendChild(document.createElement("div"));
    fileDrag("dragenter", png);
    fileDrag("dragover", png);
    expect(overlay()).not.toBeNull();
    fileDrag("dragenter", png, inner);
    fileDrag("dragleave", png);          // leaving body for inner
    expect(overlay()).not.toBeNull();
    fileDrag("dragleave", png, inner);   // leaving inner, then the window
    expect(overlay()).toBeNull();
    inner.remove();
  });

  it("keeps its depth across a pass over a field (#122)", () => {
    const field = fieldWell(FILE_DROP_ATTR);
    const inner = document.body.appendChild(document.createElement("div"));
    fileDrag("dragenter", png);
    fileDrag("dragenter", png, field);
    fileDrag("dragleave", png);
    fileDrag("dragover", png, field);    // over the field: overlay yields
    expect(overlay()).toBeNull();
    fileDrag("dragenter", png, inner);
    fileDrag("dragleave", png, field);
    fileDrag("dragover", png, inner);    // back on the canvas: re-armed
    fileDrag("dragenter", png);
    fileDrag("dragleave", png, inner);   // crossing, not leaving
    expect(overlay()).not.toBeNull();
    fileDrag("drop", png);
    expect(overlay()).toBeNull();
    field.remove();
    inner.remove();
  });

  // UX audit #14: a full-window overlay dimmed the layer list, menu bar and
  // tab strip. It now fills only its positioned parent (the preview pane), but
  // its divider still sits at the WINDOW's midpoint, where globalAssetKind
  // splits texture from mask.
  it("covers its parent, not the window, and splits at the window midpoint", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ left: 200, width: 600, top: 0, height: 400, right: 800, bottom: 400, x: 200, y: 0, toJSON: () => ({}) });
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    onTestFinished(() => { rect.mockRestore(); width.mockRestore(); });
    fileDrag("dragover", png);
    const el = overlay() as HTMLElement;
    expect(el.className).not.toContain("fixed");
    expect(el.className).toContain("absolute");
    // Window midpoint 500 minus the pane's left edge 200.
    expect(el.style.getPropertyValue("--split")).toBe("300px");
  });

  // The pane moves under a live drag (a window resize, the inspector's 200 ms
  // margin transition), so each dragover re-measures, not only a render.
  it("re-measures the split on every dragover", () => {
    const box = { left: 200, width: 600, top: 0, height: 400, right: 800, bottom: 400, x: 200, y: 0, toJSON: () => ({}) };
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ ...box }));
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    onTestFinished(() => { rect.mockRestore(); width.mockRestore(); });
    fileDrag("dragover", png);
    expect((overlay() as HTMLElement).style.getPropertyValue("--split")).toBe("300px");
    box.left = 300;
    fileDrag("dragover", png);
    expect((overlay() as HTMLElement).style.getPropertyValue("--split")).toBe("200px");
  });

  // A pane that starts right of the window's middle is all mask: the split
  // clamps to its left edge rather than going negative.
  it("clamps the split to the pane when the window midpoint falls outside it", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ left: 600, width: 400, top: 0, height: 400, right: 1000, bottom: 400, x: 600, y: 0, toJSON: () => ({}) });
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    onTestFinished(() => { rect.mockRestore(); width.mockRestore(); });
    fileDrag("dragover", png);
    expect((overlay() as HTMLElement).style.getPropertyValue("--split")).toBe("0px");
  });

  // The preview pane has a 1px left border; an absolute child is placed from
  // the padding edge, so the border comes off the split too.
  it("measures the split from the pane's padding edge, past its left border", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ left: 200, width: 600, top: 0, height: 400, right: 800, bottom: 400, x: 200, y: 0, toJSON: () => ({}) });
    const border = vi.spyOn(HTMLElement.prototype, "clientLeft", "get").mockReturnValue(1);
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    onTestFinished(() => { rect.mockRestore(); border.mockRestore(); width.mockRestore(); });
    fileDrag("dragover", png);
    expect((overlay() as HTMLElement).style.getPropertyValue("--split")).toBe("299px");
  });

  it("yields field drops to the field", () => {
    const field = fieldWell(FILE_DROP_ATTR);
    expect(fileDrag("dragover", png, field).defaultPrevented).toBe(false);
    expect(fileDrag("drop", png, field).defaultPrevented).toBe(false);
    expect(onTexture).not.toHaveBeenCalled();
    field.remove();
  });
});

it("routes the first claimed file in a mixed drop (#325)", () => {
  const e = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { files: [pdf, png] } });
  Object.defineProperty(e, "clientX", { value: 10 });
  act(() => document.body.dispatchEvent(e));
  expect(e.defaultPrevented).toBe(true);
  expect(onTexture).toHaveBeenCalledWith(png);
});
it("explains rejected file types and multiple files (#323)", async () => {
  const onFile = vi.fn();
  act(() => root.render(createElement(FileDrop, { label: "Mask", accept: { "image/png": [".png"] }, onFile })));
  const well = container.querySelector(`[${FILE_DROP_ATTR}]`)!;
  for (const [files, message] of [[[pdf], ".png"], [[png, png], "Drop one file."]] as const) {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files, items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })) } });
    await act(async () => {
      well.dispatchEvent(event);
    });
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain(message));
    const alert = container.querySelector('[role="alert"]')!;
    const browse = container.querySelector<HTMLButtonElement>("[data-file-drop-browse]")!;
    const input = container.querySelector("input")!;
    expect(browse.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(onFile).not.toHaveBeenCalled();
  }
});
// The rejection is about the drop that failed: once a file loads by another
// route (the window overlay, Open), the stale "Choose .png" must go.
it("drops a rejection once a different file is loaded", async () => {
  const props = { label: "Mask", accept: { "image/png": [".png"] }, onFile: vi.fn() };
  act(() => root.render(createElement(FileDrop, props)));
  const well = container.querySelector(`[${FILE_DROP_ATTR}]`)!;
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [pdf], items: [{ kind: "file", type: pdf.type, getAsFile: () => pdf }] } });
  await act(async () => {
    well.dispatchEvent(event);
  });
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
  act(() => root.render(createElement(FileDrop, { ...props, fileName: "rock.png" })));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  const browse = container.querySelector<HTMLButtonElement>("[data-file-drop-browse]")!;
  expect(document.getElementById(browse.getAttribute("aria-describedby")!)?.textContent).toBe("rock.png");
  expect(container.querySelector("input")!.hasAttribute("aria-invalid")).toBe(false);
});

it("names pending replacements separately from the committed artwork and its original resolution", () => {
  const props = { label: "Texture", accept: { "image/png": [".png"] }, onFile: vi.fn(),
    fileName: "committed.png", previewUrl: "blob:committed", pixels: { w: 6000, h: 3000 } };
  const pending: ArtworkImport = { id: 1, name: "new texture.png", label: "Texture",
    previousName: "committed.png", phase: "reading" };
  act(() => root.render(createElement(FileDrop, { ...props, importStatus: pending })));
  expect(container.textContent).toContain("6000 × 3000 px");
  expect(container.querySelector('img')?.getAttribute("src")).toBe("blob:committed");
  const status = container.querySelector('[role="status"]')!;
  expect(status.textContent).toContain("Reading new texture.png…");
  expect(status.textContent).toContain("committed.png remains in use");
  expect(status.textContent).not.toContain("Loaded");
  expect(status.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
  const browse = container.querySelector('[data-file-drop-browse]')!;
  expect(browse.getAttribute("aria-describedby")?.split(" ")).toContain(status.firstElementChild!.id);

  act(() => root.render(createElement(FileDrop, { ...props,
    importStatus: { ...pending, phase: "error", error: 'Could not load "new texture.png": Invalid PNG' } })));
  expect(status.textContent).toContain('Could not load "new texture.png": Invalid PNG');
  expect(status.textContent).toContain("Kept committed.png.");
  expect(status.querySelector('[aria-busy="true"]')).toBeNull();
  expect(container.querySelector('img')?.getAttribute("src")).toBe("blob:committed");
});

it("retires a rejection on a same-named replacement from another route", async () => {
  const props = { label: "Mask", accept: { "image/png": [".png"] }, onFile: vi.fn(),
    fileName: "same.png", previewUrl: "blob:old" };
  act(() => root.render(createElement(FileDrop, props)));
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [pdf],
    items: [{ kind: "file", type: pdf.type, getAsFile: () => pdf }] } });
  await act(async () => { container.querySelector(`[${FILE_DROP_ATTR}]`)!.dispatchEvent(event); });
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  act(() => root.render(createElement(FileDrop, { ...props, importStatus: {
    id: 2, label: "Mask", name: "same.png", previousName: "same.png", phase: "decoding",
  } })));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Decoding same.png…");
  act(() => root.render(createElement(FileDrop, { ...props, previewUrl: "blob:new" })));
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows vector artwork without inventing pixel resolution", () => {
  act(() => root.render(createElement(FileDrop, { label: "Image", accept: { "image/svg+xml": [".svg"] },
    onFile: vi.fn(), fileName: "partner.svg", previewUrl: "blob:vector", vector: true })));
  expect(container.textContent).toContain("partner.svg");
  expect(container.textContent).toContain("Vector artwork");
  expect(container.textContent).not.toContain(" px");
});

// #783: both messages had an English fragment that never went through t().
describe("FileDrop messages in another language (#783)", () => {
  beforeEach(async () => { await act(() => setLanguage("es")); });
  afterEach(async () => { await act(() => setLanguage("en")); });

  it("translates the whole removed note", () => {
    const props = { label: "Texture", accept: { "image/png": [".png"] }, onFile: vi.fn(), fileName: "rock.png" };
    const onClear = vi.fn();
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    act(() => { (container.querySelector('button[aria-label$="Texture"]:last-of-type') as HTMLButtonElement).click(); });
    expect(onClear).toHaveBeenCalledOnce();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    const note = container.querySelector('[role="status"]')!.textContent!;
    expect(note).toContain("Ctrl+Z lo restaura.");
    expect(note).not.toContain("brings it back");
  });

  it("joins the accepted file types in the language's own list form", async () => {
    const accept = { "image/svg+xml": [".svg"], "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"] };
    act(() => root.render(createElement(FileDrop, { label: "Image", accept, onFile: vi.fn() })));
    const well = container.querySelector(`[${FILE_DROP_ATTR}]`)!;
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [pdf], items: [{ kind: "file", type: pdf.type, getAsFile: () => pdf }] } });
    await act(async () => {
      well.dispatchEvent(event);
    });
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain(".svg, .png, .jpg o .jpeg"));
    expect(container.querySelector('[role="alert"]')!.textContent).not.toContain(" or ");
  });
});

it.each(["Texture", "Metallic mask", "Image"])(
  "names the %s browse action in empty and loaded states without an interactive drop well",
  (label) => {
    const props = { label, accept: { "image/png": [".png"] }, onFile: vi.fn() };
    act(() => root.render(createElement(FileDrop, props)));
    const emptyWell = container.querySelector(`[${FILE_DROP_ATTR}]`)!;
    expect(emptyWell.getAttribute("role")).toBe("presentation");
    expect(emptyWell.getAttribute("tabindex")).toBeNull();
    expect(container.querySelector(`[aria-label="Browse ${label}"]`)).not.toBeNull();

    act(() => root.render(createElement(FileDrop, { ...props, fileName: "asset.png", onClear: vi.fn() })));
    const loadedWell = container.querySelector(`[${FILE_DROP_ATTR}]`)!;
    expect(Array.from(loadedWell.querySelectorAll(":scope > button")).map((button) => button.getAttribute("aria-label")))
      .toEqual([`Browse ${label}`, `Remove ${label}`]);
  },
);

// #426: the X clears at once, so the well says how to get the file back —
// the caller's own undo when it returns one (texture/mask live outside
// history), otherwise the history's ⌘Z.
describe("FileDrop remove cue (#426)", () => {
  const props = { label: "Texture", accept: { "image/png": [".png"] }, onFile: vi.fn(), fileName: "rock.png" };
  const clickRemove = () => act(() => {
    (container.querySelector('[aria-label="Remove Texture"]') as HTMLButtonElement).click();
  });

  it("offers the caller's undo while the well is empty", () => {
    const undo = vi.fn();
    const onClear = vi.fn(() => undo);
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    expect(container.querySelector('[role="status"]')!.textContent).toContain("Removed rock.png");
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Undo")!;
    act(() => button.click());
    expect(undo).toHaveBeenCalledOnce();
  });

  it("names ⌘Z when the clear is in history", () => {
    // isMacOS() reads the user agent; happy-dom's is Linux (Ctrl+Z).
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    onTestFinished(() => ua.mockRestore());
    const onClear = vi.fn();
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    const note = container.querySelector('[role="status"]')!.textContent!;
    expect(note).toContain("⌘Z");
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Undo")).toBe(false);
  });

  it("names Ctrl+Z off macOS", () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    onTestFinished(() => ua.mockRestore());
    const onClear = vi.fn();
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    expect(container.querySelector('[role="status"]')!.textContent).toContain("Ctrl+Z brings it back");
  });

  it("keeps keyboard focus on Browse across the X and its Undo", () => {
    const onClear = vi.fn(() => vi.fn());
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    // The X unmounted with the file; focus went to its Undo, not <body>.
    expect(document.activeElement?.textContent).toBe("Undo");
    act(() => (document.activeElement as HTMLButtonElement).click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Browse Texture");
  });

  it("returns focus to Browse when the clear has no undo of its own", () => {
    const onClear = vi.fn();
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Browse Texture");
  });

  it("drops the note once a file is loaded again", () => {
    const onClear = vi.fn();
    act(() => root.render(createElement(FileDrop, { ...props, onClear })));
    clickRemove();
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: "other.png" })));
    expect(container.querySelector('[role="status"]')!.textContent).toBe("");
    // Emptied by another route later (an Open without this asset): no stale note.
    act(() => root.render(createElement(FileDrop, { ...props, onClear, fileName: undefined })));
    expect(container.querySelector('[role="status"]')!.textContent).toBe("");
  });
});

// Phone layout, Phase 5 (Task 5.4): a phone has no file drag, so each well's
// Browse is how a finger loads art. It opens the well's own file input
// (react-dropzone's, not the File System Access picker), which lists the
// well's image types. Measured in Task 5.1: every Browse 50x44, chooser opened.
it("Browse opens the well's own file input, asking for the well's image types", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wellRoot = createRoot(host);
  onTestFinished(() => { act(() => wellRoot.unmount()); host.remove(); });
  act(() => {
    wellRoot.render(createElement(FileDrop, {
      label: "Texture", onFile: vi.fn(),
      accept: { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] },
    }));
  });
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  const click = vi.spyOn(input, "click").mockImplementation(() => {});
  act(() => { (host.querySelector('button[aria-label="Browse Texture"]') as HTMLButtonElement).click(); });
  expect(click).toHaveBeenCalledTimes(1);
  for (const type of ["image/png", ".png", "image/jpeg", ".jpg", "image/webp"]) expect(input.accept).toContain(type);
});
