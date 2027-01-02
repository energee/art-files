// confirm-overwrite.test.ts — the check before a Save rewrites a bound file in
// place (#682). A file another tab or app changed since this tab last saw it
// stops for a native alert; an unchanged or missing file saves directly.
// An unknown baseline asks rather than blessing an unread file.
import { beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  mtime: 100 as number | null,
  statFails: false,
  answer: "Cancel",
  message: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  exists: async () => native.mtime !== null,
  readFile: async () => new Uint8Array([1]),
  stat: async () => {
    if (native.statFails) throw new Error("no access");
    return { mtime: new Date(native.mtime!) };
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: native.message }));
import { confirmOverwrite } from "../src/files";

beforeEach(() => {
  native.mtime = 100;
  native.statFails = false;
  native.message.mockReset();
  native.message.mockImplementation(async () => native.answer);
});

it("saves without asking when the file is as this tab last saw it", async () => {
  expect(await confirmOverwrite("/a/Beer.label", 100)).toMatchObject({ choice: "overwrite" });
  expect(native.message).not.toHaveBeenCalled();
});

it("asks when the baseline is unknown, but saves a missing file without asking", async () => {
  native.answer = "Cancel";
  expect(await confirmOverwrite("/a/Beer.label", undefined)).toMatchObject({ choice: "cancel" });
  expect(native.message).toHaveBeenCalledOnce();
  native.message.mockClear();
  native.mtime = null;
  expect(await confirmOverwrite("/a/Beer.label", 100)).toEqual({ choice: "overwrite", version: null });
  expect(native.message).not.toHaveBeenCalled();
});

it("stops when revoked read access prevents checking for external changes", async () => {
  native.statFails = true;
  await expect(confirmOverwrite("/a/Beer.label", 50)).rejects.toThrow(
    "Could not check whether Beer.label changed. Restore access or use Save As to save a separate copy. no access",
  );
  expect(native.message).not.toHaveBeenCalled();
});

it.each([
  ["Overwrite", "overwrite"],
  ["Save As…", "save-as"],
  ["Cancel", "cancel"],
  ["anything else", "cancel"],
])("a changed file asks, and %s means %s", async (answer, choice) => {
  native.answer = answer;
  expect(await confirmOverwrite("/a/Beer.label", 50)).toMatchObject({ choice });
  expect(native.message).toHaveBeenCalledOnce();
});

// NSAlert's first button answers Return, so it must not be the destructive one.
it("names the file, and Return means Save As, not Overwrite", async () => {
  await confirmOverwrite("/a/Beer.label", 50);
  const [text, options] = native.message.mock.calls[0];
  expect(`${options.title} ${text}`).toContain("Beer.label");
  expect(options.buttons).toEqual({ yes: "Save As…", no: "Overwrite", cancel: "Cancel" });
});
