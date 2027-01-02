// @vitest-environment happy-dom
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesPart } from "../src/filePickers";
import { saveNativeLabelCopy } from "../src/files";
import { reviewUsageRepair, saveUsageRepair, scanUsageFolder } from "../src/masterUsageFiles";
import { packLabel, packMaster, unpackLabel } from "../src/model/files";
import { analyzeMasterUsage, inspectUsageBytes } from "../src/model/masterUsage";
import { repairUsageLabel } from "../src/model/masterUsageRepair";
import { starterMaster } from "../src/model/starterLayers";
import en from "../src/locales/en";
import de from "../src/locales/de";
import es from "../src/locales/es";
import fr from "../src/locales/fr";
import pt from "../src/locales/pt";

const io = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn(), remove: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), readDir: vi.fn(), lstat: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@/nativeSaveLock", () => import("./native-save-lock"));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: io.save }));
vi.mock("@tauri-apps/plugin-fs", () => ({ open: io.open, remove: io.remove, readFile: io.readFile, writeFile: io.writeFile, readDir: io.readDir, lstat: io.lstat }));
const master = starterMaster();
const masterBytes = packMaster(master, {});
const original = packLabel({ formatVersion: 3, masterId: master.id, masterHint: "old.master", values: {}, enabledVariants: [] }, {});
const signal = () => new AbortController().signal;
const regular = (name: string) => ({ name, isFile: true, isDirectory: false, isSymlink: false });
function browserFile(path: string, bytes: Uint8Array): File {
  const file = new File([bytesPart(bytes)], path.split("/").pop()!);
  Object.defineProperty(file, "webkitRelativePath", { value: `chosen/${path}` });
  return file;
}
async function scanned() { return scanUsageFolder("/chosen", signal(), () => {}); }
beforeEach(() => {
  for (const mock of Object.values(io)) mock.mockReset();
  io.open.mockResolvedValue({ close: vi.fn() });
  io.readDir.mockResolvedValue([regular("one.label"), regular("moved.master")]);
  io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? original : masterBytes);
  io.lstat.mockImplementation(async (path: string) => ({ isFile: /\.(label|master)$/.test(path), isDirectory: !/\.(label|master)$/.test(path), isSymlink: false, size: 100 }));
  io.save.mockResolvedValue("/chosen/one-relinked.label");
});
afterEach(() => vi.restoreAllMocks());

describe("reviewed saved-path repair", () => {
  it.each([3, 4])("scans and repairs v%s approvals, retaining raw data and the old-reader version guard", async formatVersion => {
    const json = { formatVersion, masterId: master.id, masterHint: "old.master", values: { title: "Retain me" }, enabledVariants: [], dormant: {}, approval: { approvedAt: 1234, artwork: "a".repeat(64), dpi: 600, bleedIn: 0.1, cmyk: false, pair: false }, futureData: { approvedBy: "Operator", path: "../art/original.png" } };
    const entries = { "label.json": strToU8(JSON.stringify(json)), "texture/print.png": new Uint8Array([1, 2, 3]), "future/proof.bin": new Uint8Array([8, 9]) };
    const originalBytes = zipSync(entries);
    const retained = originalBytes.slice();
    io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? originalBytes : masterBytes);
    const scan = await scanned();
    expect(scan.complete).toBe(true);
    expect(scan.issues).toEqual([]);
    expect(analyzeMasterUsage(scan).invalid).toEqual([]);
    expect(await reviewUsageRepair(scan, "one.label", signal())).toMatchObject({ masterId: master.id, newHint: "moved.master" });
    const repaired = repairUsageLabel(originalBytes, master.id, "old.master", "moved.master");
    const unpacked = unzipSync(repaired);
    expect(JSON.parse(strFromU8(unpacked["label.json"]))).toEqual({ ...json, formatVersion: 4, masterHint: "moved.master" });
    expect(inspectUsageBytes(repaired, "repaired.label", "label")).toEqual({ path: "repaired.label", kind: "label", id: master.id, hint: "moved.master" });
    expect(originalBytes).toEqual(retained);
    expect(unpacked["texture/print.png"]).toEqual(entries["texture/print.png"]);
    expect(unpacked["future/proof.bin"]).toEqual(entries["future/proof.bin"]);
    expect(unpackLabel(repaired).label).toMatchObject({ masterId: master.id, masterHint: "moved.master", values: { title: "Retain me" }, approval: json.approval });
    expect(unpackLabel(repaired).assets.texture?.bytes).toEqual(entries["texture/print.png"]);
  });

  it("reopens a desktop sibling copy against the same ID, without writing originals or masters", async () => {
    const scan = await scanned();
    const review = await reviewUsageRepair(scan, "one.label", signal());
    expect(review).toMatchObject({ masterId: master.id, oldHint: "old.master", newHint: "moved.master" });
    expect(io.writeFile).not.toHaveBeenCalled();
    expect(await saveUsageRepair(review, signal())).toBe("/chosen/one-relinked.label");
    const [path, bytes, options] = io.writeFile.mock.calls[0];
    expect(path).toBe("/chosen/one-relinked.label");
    expect(options).toEqual({ createNew: true });
    const repaired = inspectUsageBytes(bytes, "one-relinked.label", "label");
    expect(analyzeMasterUsage({ ...scan, files: [scan.files.find((file) => file.kind === "master")!, repaired] }).groups[0].labels[0].status).toBe("resolved");
    expect(io.writeFile).toHaveBeenCalledTimes(1);
  });

  it("repairs redirected paths only to the saved ID, never to the different master at that path", async () => {
    const other = packMaster({ ...master, id: "different-id" }, {});
    io.readDir.mockResolvedValue([regular("one.label"), regular("moved.master"), regular("old.master")]);
    io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? original : path.endsWith("old.master") ? other : masterBytes);
    const review = await reviewUsageRepair(await scanned(), "one.label", signal());
    await saveUsageRepair(review, signal());
    expect(unpackLabel(io.writeFile.mock.calls[0][1]).label).toMatchObject({ masterId: master.id, masterHint: "moved.master" });
  });

  it.each(["duplicate", "unreadable", "changed-label", "changed-master"])("refuses %s discovered after review, including while the save picker is open", async (change) => {
    const review = await reviewUsageRepair(await scanned(), "one.label", signal());
    io.save.mockImplementation(async () => {
      if (change === "duplicate") io.readDir.mockResolvedValue([regular("one.label"), regular("moved.master"), regular("copy.master")]);
      if (change === "unreadable") io.readFile.mockRejectedValue(new Error("Permission denied"));
      if (change === "changed-label") io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? packLabel({ formatVersion: 3, masterId: master.id, masterHint: "old.master", values: { title: "Changed" }, enabledVariants: [] }, {}) : masterBytes);
      if (change === "changed-master") io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? original : packMaster({ ...master, name: "Changed" }, {}));
      return "/chosen/one-relinked.label";
    });
    await expect(saveUsageRepair(review, signal())).rejects.toThrow();
    expect(io.writeFile).not.toHaveBeenCalled();
  });

  it("refuses an unreadable potential duplicate even when another master has a matching ID", async () => {
    io.readDir.mockResolvedValue([regular("one.label"), regular("moved.master"), regular("unreadable.master")]);
    io.readFile.mockImplementation(async (path: string) => {
      if (path.endsWith("unreadable.master")) throw new Error("Permission denied");
      return path.endsWith(".label") ? original : masterBytes;
    });
    await expect(reviewUsageRepair(await scanned(), "one.label", signal())).rejects.toThrow("one readable master");
    expect(io.save).not.toHaveBeenCalled();
  });

  it("refuses a target replaced by a symlink while the copy picker is open", async () => {
    const review = await reviewUsageRepair(await scanned(), "one.label", signal());
    io.save.mockImplementation(async () => {
      io.lstat.mockImplementation(async (path: string) => ({ isDirectory: path === "/chosen", isFile: path.endsWith(".label"), isSymlink: path.endsWith(".master"), size: 100 }));
      return "/chosen/one-relinked.label";
    });
    await expect(saveUsageRepair(review, signal())).rejects.toThrow();
    expect(io.writeFile).not.toHaveBeenCalled();
  });

  it("detects a source changed between the initial scan and review", async () => {
    const scan = await scanned();
    io.readFile.mockImplementation(async (path: string) => path.endsWith(".label")
      ? packLabel({ formatVersion: 3, masterId: master.id, masterHint: "old.master", values: { title: "External change" }, enabledVariants: [] }, {}) : masterBytes);
    await expect(reviewUsageRepair(scan, "one.label", signal())).rejects.toThrow("changed");
    expect(io.save).not.toHaveBeenCalled();
  });

  it("leaves a competing save and its lock intact when the chosen copy is busy", async () => {
    const review = await reviewUsageRepair(await scanned(), "one.label", signal());
    io.open.mockRejectedValue(new Error("File already exists"));
    await expect(saveUsageRepair(review, signal())).rejects.toThrow("Another save");
    expect(io.writeFile).not.toHaveBeenCalled();
    expect(io.remove).not.toHaveBeenCalled();
  });

  it("keeps cancellation and existing-file failures non-destructive", async () => {
    const review = await reviewUsageRepair(await scanned(), "one.label", signal());
    io.save.mockResolvedValue(null);
    expect(await saveUsageRepair(review, signal())).toBeNull();
    expect(io.writeFile).not.toHaveBeenCalled();
    io.save.mockResolvedValue("/chosen/one.label");
    io.writeFile.mockRejectedValue(new Error("File already exists"));
    await expect(saveUsageRepair(review, signal())).rejects.toThrow("File already exists");
    expect(io.writeFile.mock.calls[0][2]).toEqual({ createNew: true });
    const aborted = new AbortController(); aborted.abort();
    io.writeFile.mockClear();
    await expect(saveUsageRepair(review, aborted.signal)).rejects.toThrow();
    expect(io.writeFile).not.toHaveBeenCalled();
  });

  it.each(["/other/repaired.label", "/chosen/repaired.master", "/chosen/repaired"])("refuses unsafe copy destination %s before building", async (path) => {
    io.save.mockResolvedValue(path);
    const build = vi.fn().mockResolvedValue(original);
    await expect(saveNativeLabelCopy("/chosen/one-relinked.label", build)).rejects.toThrow("original label folder");
    expect(build).not.toHaveBeenCalled();
    expect(io.writeFile).not.toHaveBeenCalled();
  });

  it("downloads a browser repair with a relative path suitable for the original label subfolder", async () => {
    const selected = [browserFile("labels/one.label", original), browserFile("masters/moved.master", masterBytes)];
    const review = await reviewUsageRepair(await scanUsageFolder(selected, signal(), () => {}), "labels/one.label", signal());
    expect(review.newHint).toBe("../masters/moved.master");
    let downloaded: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => { downloaded = blob as Blob; return "blob:repair"; });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    expect(await saveUsageRepair(review, signal())).toBe("one-relinked.label");
    expect(click).toHaveBeenCalledOnce();
    expect(unpackLabel(new Uint8Array(await downloaded!.arrayBuffer())).label).toMatchObject({ masterId: master.id, masterHint: "../masters/moved.master" });
    expect(io.save).not.toHaveBeenCalled(); expect(io.writeFile).not.toHaveBeenCalled();
  });

  it("preserves supported v2 data rather than migrating it during path repair", () => {
    const json = { formatVersion: 2, masterId: master.id, masterHint: "old.master", values: {}, futureData: { keep: true } };
    const repaired = repairUsageLabel(zipSync({ "label.json": strToU8(JSON.stringify(json)) }), master.id, "old.master", "new.master");
    expect(JSON.parse(strFromU8(unzipSync(repaired)["label.json"]))).toEqual({ ...json, masterHint: "new.master" });
    expect(unpackLabel(repaired).v2).toMatchObject({ masterId: master.id, masterHint: "new.master" });
  });

  it("rejects duplicate asset entries rather than silently discarding one", () => {
    const entries = unzipSync(original);
    const bytes = zipSync({ ...entries, "custom/x/a.png": new Uint8Array([1]), "custom/x/b.png": new Uint8Array([2]) });
    const from = strToU8("custom/x/b.png"); const to = strToU8("custom/x/a.png");
    for (let at = 0; at <= bytes.length - from.length; at++) {
      if (from.every((byte, index) => bytes[at + index] === byte)) bytes.set(to, at);
    }
    expect(() => repairUsageLabel(bytes, master.id, "old.master", "new.master")).toThrow("without losing data");
  });

  it("refuses unsupported or changed metadata instead of repacking a different document", () => {
    expect(() => repairUsageLabel(original, "different-id", "old.master", "new.master")).toThrow();
    expect(() => repairUsageLabel(original, master.id, "changed.master", "new.master")).toThrow();
    expect(() => repairUsageLabel(zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 99, masterId: master.id, masterHint: "old.master" })) }), master.id, "old.master", "new.master")).toThrow();
  });

  it("provides translated repair actions, folder guidance and stale-file errors in all five locales", () => {
    for (const key of ["Review relink…", "Confirm and download repaired label", "Save the repaired copy as a new .label in the original label folder.", "The label or matching master changed. Choose the folder again and review the new files."] as const) {
      expect(en[key]).toBeTruthy();
      for (const locale of [de, es, fr, pt]) { expect(locale[key]).toBeTruthy(); expect(locale[key]).not.toBe(en[key]); }
    }
  });
});
