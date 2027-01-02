import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { packLabel, packMaster } from "../src/model/files";
import { analyzeMasterUsage, inspectUsageBytes, usageHintPath, type UsageFile, type UsageScan } from "../src/model/masterUsage";
import { starterMaster } from "../src/model/starterLayers";

const master = starterMaster();
function label(path: string, id = master.id, hint?: string): UsageFile {
  return inspectUsageBytes(packLabel({ formatVersion: 3, masterId: id, values: {}, enabledVariants: [], masterHint: hint }, {}), path, "label");
}
function scan(files: UsageFile[], overrides: Partial<UsageScan> = {}): UsageScan {
  return { root: "/chosen", native: true, files, complete: true, issues: [], ...overrides };
}
const masterFile = inspectUsageBytes(packMaster(master, {}), "masters/design.master", "master");

describe("master usage metadata", () => {
  it("groups saved labels by ID, retaining selected masters with no dependents", () => {
    const other = inspectUsageBytes(packMaster({ ...master, id: "other" }, {}), "unused.master", "master");
    const result = analyzeMasterUsage(scan([masterFile, other, label("labels/one.label", master.id, "../masters/design.master"), label("two.label")]));
    const group = result.groups.find((entry) => entry.id === master.id)!;
    expect(group.labels.map((entry) => [entry.label.path, entry.status])).toEqual([["labels/one.label", "resolved"], ["two.label", "resolved"]]);
    expect(result.groups.find((entry) => entry.id === "other")?.labels).toEqual([]);
    expect(result.invalid).toEqual([]);
  });

  it("distinguishes actually absent in-folder paths from unknown external or absent hints", () => {
    const result = analyzeMasterUsage(scan([
      label("missing.label", "lost", "./gone.master"), label("outside.label", "outside", "../external.master"), label("no-hint.label", "no-hint"),
    ]));
    expect(Object.fromEntries(result.groups.map((group) => [group.id, group.labels[0].status]))).toEqual({ lost: "missing", outside: "unknown", "no-hint": "unknown" });
    const incomplete = analyzeMasterUsage(scan([label("missing.label", "lost", "gone.master")], { complete: false }));
    expect(incomplete.groups[0].labels[0].status).toBe("unknown");
  });

  it("reports moved IDs and redirected saved paths without rebinding the label", () => {
    const wrong = inspectUsageBytes(packMaster({ ...master, id: "replacement" }, {}), "old.master", "master");
    const result = analyzeMasterUsage(scan([masterFile, wrong, label("moved.label", master.id, "gone.master"), label("redirected.label", master.id, "old.master")]));
    const labels = result.groups.find((group) => group.id === master.id)!.labels;
    expect(labels.map((entry) => entry.status)).toEqual(["stale", "redirected"]);
    expect(labels[1].label.id).toBe(master.id);
    expect(labels[1].hintedMaster?.id).toBe("replacement");
  });

  it("retains invalid file IDs for duplicate ambiguity instead of choosing a healthy copy", () => {
    const invalid = inspectUsageBytes(strToU8(JSON.stringify({ ...master, layers: "broken" })), "broken.master", "master");
    const result = analyzeMasterUsage(scan([masterFile, invalid, label("dependent.label", master.id, "masters/design.master")]));
    expect(result.invalid[0]).toMatchObject({ id: master.id, path: "broken.master" });
    expect(result.invalid[0].error).toContain("missing layers");
    expect(result.groups[0].masters).toHaveLength(2);
    expect(result.groups[0].labels[0].status).toBe("ambiguous");
  });

  it("marks a corrupt hinted file as invalid, not missing", () => {
    const invalid = inspectUsageBytes(strToU8("not a zip"), "bad.master", "master");
    const result = analyzeMasterUsage(scan([invalid, label("one.label", "unreadable", "bad.master")]));
    expect(result.groups[0].labels[0].status).toBe("invalid");
    expect(result.invalid).toEqual([invalid]);
  });

  it("accepts supported v2 metadata but reports legacy, newer, malformed and missing metadata", () => {
    const v2 = inspectUsageBytes(zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 2, masterId: "v2", values: {} })) }), "v2.label", "label");
    expect(v2).toMatchObject({ id: "v2" });
    expect(v2.error).toBeUndefined();
    const future = inspectUsageBytes(zipSync({ "label.json": strToU8('{"formatVersion":99,"masterId":"future"}') }), "future.label", "label");
    expect(future).toMatchObject({ id: "future" });
    expect(future.error).toContain("newer version");
    for (const bytes of [zipSync({ "config.json": strToU8("{}") }), zipSync({ "label.json": strToU8("{") }), zipSync({})]) {
      expect(inspectUsageBytes(bytes, "bad.label", "label").error).toBeTruthy();
    }
  });

  it("does not inflate artwork but enforces the existing metadata entry limit", () => {
    const bytes = packMaster(master, { texture: { name: "huge.png", bytes: new Uint8Array([1, 2, 3]) } });
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 0; at + 30 < bytes.length; at++) {
      if (data.getUint32(at, true) !== 0x04034b50) continue;
      const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + data.getUint16(at + 26, true)));
      if (name === "texture/huge.png") data.setUint32(at + 22, 129 * 1024 * 1024, true);
    }
    expect(inspectUsageBytes(bytes, "art.master", "master").error).toBeUndefined();
    // A declared oversize metadata entry is refused before decompression.
    data.setUint32(22, 129 * 1024 * 1024, true);
    expect(inspectUsageBytes(bytes, "large.master", "master").error).toContain("128 MiB");
  });

  it("rejects duplicate metadata instead of accepting the last archive entry", () => {
    const bytes = zipSync({ "label.json": strToU8('{"formatVersion":3,"masterId":"first"}'), "other.json": strToU8('{"formatVersion":3,"masterId":"last"}') });
    const from = strToU8("other.json");
    const to = strToU8("label.json");
    for (let at = 0; at <= bytes.length - from.length; at++) {
      if (from.every((byte, index) => bytes[at + index] === byte)) bytes.set(to, at);
    }
    expect(inspectUsageBytes(bytes, "duplicate.label", "label").error).toContain("duplicate metadata");
  });
});

describe("usage path trust", () => {
  it.each([
    ["../masters/design.master", "masters/design.master"], ["/chosen/masters/design.master", "masters/design.master"],
    ["/chosen-neighbor/design.master", undefined], ["../../outside.master", undefined],
    ["/chosen/../outside.master", undefined], ["https://example.test/design.master", undefined],
    ["file:///chosen/design.master", undefined], ["/chosen/design.master\0", undefined], ["asset.png", undefined],
  ])("resolves %s only within the selected tree", (hint, expected) => {
    expect(usageHintPath("labels/one.label", hint, scan([]))).toBe(expected);
  });

  it("does not equate browser folder names with absolute native paths", () => {
    const browser = scan([], { root: "chosen", native: false });
    expect(usageHintPath("one.label", "/chosen/master.master", browser)).toBeUndefined();
    expect(usageHintPath("one.label", "C:\\chosen\\master.master", browser)).toBeUndefined();
    expect(usageHintPath("labels/one.label", "../master.master", browser)).toBe("master.master");
  });

  it("allows selected filesystem roots and compares UNC paths without case-sensitive aliases", () => {
    expect(usageHintPath("one.label", "/design.master", scan([], { root: "/" }))).toBe("design.master");
    const unc = scan([{ ...masterFile, path: "Design.master" }, label("one.label", master.id, "//SERVER/Share/Design.master")], { root: "//server/share" });
    expect(analyzeMasterUsage(unc).groups[0].labels[0].status).toBe("resolved");
  });

  it("handles Windows case and separators without allowing sibling folders or drive-relative hints", () => {
    const windows = scan([], { root: "C:\\Chosen" });
    expect(usageHintPath("one.label", "c:\\chosen\\Design.master", windows)).toBe("Design.master");
    expect(usageHintPath("one.label", "C:\\Chosen-extra\\Design.master", windows)).toBeUndefined();
    expect(usageHintPath("one.label", "C:Design.master", windows)).toBeUndefined();
    expect(usageHintPath("one.label", "/C:/Chosen/Design.master", windows)).toBeUndefined();
    const result = analyzeMasterUsage(scan([{ ...masterFile, path: "Design.master" }, label("one.label", master.id, "design.master")], { root: "C:\\Chosen" }));
    expect(result.groups[0].labels[0].status).toBe("resolved");
  });
});
