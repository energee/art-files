// @vitest-environment happy-dom
import { IDBFactory } from "fake-indexeddb";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MasterLibrary } from "../src/components/MasterLibrary";
import { cachedMaster } from "../src/masterCache";
import { keepRevision, masterHistory, readRevision } from "../src/masterHistory";
import { rememberMaster } from "../src/masters";
import { packMaster, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import type { Master } from "../src/model/layers";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/assets/io", () => ({ saveBytes: download }));
vi.mock("@/components/MasterPreview", () => ({
  MasterPreview: ({ master }: { master: Master }) => <output>{master.name}</output>,
  MasterComparison: ({ before, after, onReady }: {
    before: { master: Master }; after: { master: Master }; onReady: (ready: boolean) => void;
  }) => {
    useEffect(() => { onReady(true); }, [onReady]);
    return <output>{before.master.name} → {after.master.name}</output>;
  },
}));

const current = { ...starterMaster(), id: "shared-recipes", name: "In library" };
const previous = { ...current, name: "Archive" };
const live = { ...current, name: "Private unfinished edit" };
const library = { [current.id]: { name: current.name, path: "Recipes.master", inLibrary: true } };
const saved = vi.fn();
const closed = vi.fn();
let root: Root;
let host: HTMLElement;

function action(label: string) {
  const button = [...document.querySelectorAll("button")].find((el) => !el.closest("[hidden]") && el.textContent?.trim() === label);
  if (!button) throw new Error(`Missing ${label}`);
  return button;
}
async function click(label: string) { await act(async () => { action(label).click(); }); }
async function waitForText(text: string, selector = "body") {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.querySelector(selector)?.textContent).toContain(text);
  });
}

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("showOpenFilePicker", undefined);
  localStorage.clear();
  saved.mockClear(); download.mockClear(); closed.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await rememberMaster(current, "Recipes.master", packMaster(current, {}));
  const earlier = { ...previous, name: "Earlier archive" };
  await keepRevision(earlier, packMaster(earlier, {}));
  await keepRevision(previous, packMaster(previous, {}));
  await act(async () => root.render(<MasterLibrary open library={library} current={live} currentAssets={{}} dirty
    onSaved={saved} onRefresh={vi.fn()} onClose={closed} onChoose={vi.fn()} />));
  await click("Revision history");
  await waitForText("In library → Archive");
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("keeps history in one dialog and returns focus and the search to master details", async () => {
  const dialog = document.querySelector('[role="dialog"]');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await click("Back to master details");
  expect(document.querySelector('[role="dialog"]')).toBe(dialog);
  expect(document.activeElement).toBe(action("Revision history"));
  expect(closed).not.toHaveBeenCalled();

  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Recipes.master");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Revision history");
  await waitForText("In library → Archive");
  await click("Restore revision…");
  await click("Back to master details");
  expect(search.value).toBe("Recipes.master");
  expect(saved).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  await click("Revision history");
  await waitForText("In library → Archive");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("preserves the selected revision across sections while discarding an unconfirmed restore", async () => {
  const revision = document.querySelector<HTMLButtonElement>('[aria-label="Saved revision"]')!;
  await act(async () => revision.click());
  const earlier = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.includes("Earlier archive"))!;
  await act(async () => earlier.click());
  await waitForText("In library → Earlier archive");
  await click("Restore revision…");
  await click("Master usage…");
  expect(document.querySelector('section[aria-label="Revision history"]')?.hasAttribute("hidden")).toBe(true);
  await click("Revision history");
  expect(revision.textContent).toContain("Earlier archive");
  expect(document.querySelector('section[aria-label="Revision history"] [role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('section[aria-label="Revision history"]'));
  await click("Restore revision…");
  await click("Replace master");
  await waitForText("Master restored.");
  expect(unpackMaster((await cachedMaster(current.id))!).master.name).toBe("Earlier archive");
});

it("steps through revisions in both directions and retains the revision and library query on return", async () => {
  expect(action("Newer revision").disabled).toBe(true);
  expect(document.body.textContent).toContain("Revision 1 of 2");
  await click("Older revision");
  await waitForText("In library → Earlier archive");
  expect(action("Older revision").disabled).toBe(true);
  expect(document.body.textContent).toContain("Revision 2 of 2");
  await click("Newer revision");
  await waitForText("In library → Archive");
  await click("Older revision");
  await waitForText("In library → Earlier archive");
  await click("Back to master details");
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search masters"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Recipes.master");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Revision history");
  expect(document.querySelector('[aria-label="Saved revision"]')?.textContent).toContain("Earlier archive");
  await click("Restore revision…");
  expect(action("Newer revision").disabled).toBe(true);
  expect(action("Older revision").disabled).toBe(true);
  await click("Back to master details");
  expect(search.value).toBe("Recipes.master");
  expect(document.activeElement).toBe(action("Revision history"));
  expect(saved).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});

it("returns to details with the independent copy selected instead of leaving an empty history workspace", async () => {
  await click("Save independent copy…");
  // The success notice precedes the asynchronous library read. Verify the
  // selected copy in the details pane, not the same name in the notice.
  await waitForText("Archive copy", 'section[aria-label="Master details"]');
  expect(document.querySelector('section[aria-label="Revision history"]:not([hidden])')).toBeNull();
  expect(document.querySelector('nav button[aria-current="page"]')?.textContent).toBe("Master details");
  expect(saved).not.toHaveBeenCalled();
  expect(closed).not.toHaveBeenCalled();
  expect(download).toHaveBeenCalledOnce();
});

it("does not resurrect cleared revisions when history is revisited", async () => {
  await click("Clear history…");
  await click("Delete revisions");
  expect(await masterHistory(current.id)).toEqual([]);
  await click("Revision history");
  expect(document.querySelector('section[aria-label="Revision history"]')?.textContent).toContain("No previous saves on this device.");
  expect(document.querySelector('section[aria-label="Revision history"] [aria-label="Saved revision"]')).toBeNull();
  expect([...document.querySelectorAll('section[aria-label="Revision history"] button')].some((button) => button.textContent === "Restore revision…")).toBe(false);
  expect(saved).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});

it("uses Escape to return from history without closing the library", async () => {
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.querySelector('section[aria-label="Revision history"]:not([hidden])')).toBeNull();
  expect(document.activeElement).toBe(action("Revision history"));
  expect(closed).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});

it("compares saved copies only, confirms explicitly and offers an update rather than applying it to a dirty label", async () => {
  await click("Affected existing labels");
  expect(document.activeElement).toBe(document.querySelector('[role="region"][aria-label="Affected existing labels"]'));
  await click("Visual comparison");
  expect(document.activeElement).toBe(document.querySelector('[role="region"][aria-label="Visual comparison"]'));
  expect(document.body.textContent).toContain("In library → Archive");
  await click("Restore revision…");
  expect(document.activeElement).toBe(action("Cancel"));
  await click("Cancel");
  expect(document.activeElement).toBe(action("Restore revision…"));
  expect(saved).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  expect(unpackMaster((await cachedMaster(current.id))!).master).toEqual(current);
  await click("Restore revision…");
  await click("Replace master");
  await waitForText("Master restored.");
  expect(unpackMaster((await cachedMaster(current.id))!).master).toEqual(previous);
  expect(unpackMaster(download.mock.calls[0][0]).master).toEqual(previous);
  expect(saved).toHaveBeenCalledWith({ master: previous, assets: {} });
  expect(document.body.textContent).toContain(live.name);
  const [rollback] = await masterHistory(current.id);
  expect((await readRevision(rollback)).master).toEqual(current);
});

it("does not overwrite a browser library save made after review opened", async () => {
  const concurrent = { ...current, name: "Updated elsewhere" };
  await rememberMaster(concurrent, "Recipes.master", packMaster(concurrent, {}));
  await click("Restore revision…");
  await click("Replace master");
  await waitForText("Review it again.");
  expect(unpackMaster((await cachedMaster(current.id))!).master).toEqual(concurrent);
  expect(download).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});
