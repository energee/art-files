import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { proofArchive, readApprovedProof } from "../src/artworkApproval";
import { readPortableZip } from "../src/portableZip";
import { buildProofOutput, compareProofPixels, type ProofRaster } from "../src/artworkComparison";
import type { BatchExportJob } from "../src/batchExport";
import type { PrintApproval } from "../src/model/layers";

const approval: PrintApproval = { approvedAt: 1712123400000, artwork: "a".repeat(64), dpi: 300, bleedIn: 0.125, cmyk: false, pair: false };
const art = strToU8("%PDF-1.7\noriginal approved artwork\n%%EOF");
const mask = strToU8("%PDF-1.7\noriginal approved mask\n%%EOF");
const signal = () => new AbortController().signal;
const readApprovalZip = (bytes: Uint8Array) => readPortableZip(bytes, "proof");
function job(pair = false): BatchExportJob {
  return { name: "Proof", inspect: async () => [], release: vi.fn(), async *build() {
    yield { suffix: ".pdf", bytes: art };
    if (pair) yield { suffix: "-mask.pdf", bytes: mask };
  } };
}
const handoff = { title: "Café", recommendations: [], verified: [] };
function archive(pair = false) {
  return proofArchive(pair ? { art, mask } : { art }, { ...approval, pair }, handoff, signal());
}
function replaceMetadata(files: Record<string, Uint8Array>, edit: (record: Record<string, unknown>) => void) {
  const record = JSON.parse(new TextDecoder().decode(files["approval.json"]));
  edit(record);
  files["approval.json"] = strToU8(JSON.stringify(record));
  return zipSync(files);
}
function solid(width: number, height: number, color = [255, 255, 255, 255]): ProofRaster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set(color, at);
  return { width, height, data };
}

describe("saved approved proof validation", () => {
  it.each([false, true])("reads earlier proofs without a print sheet as well as new handoffs (pair=%s)", async pair => {
    const current = await archive(pair);
    const files = unzipSync(current);
    delete files["print-specs.txt"];
    const legacy = replaceMetadata(files, record => { delete record.sheetSha256; });
    for (const bytes of [legacy, current]) {
      const result = await readApprovedProof(bytes, { ...approval, pair }, signal());
      expect(result.art).toEqual(art);
      expect(result.mask).toEqual(pair ? mask : undefined);
    }
  });

  it("delivers the right ink instructions, approval identity and file hashes without editable sources", async () => {
    const paired = unzipSync(await archive(true));
    expect(Object.keys(paired).sort()).toEqual(["approval.json", "approved-mask.pdf", "approved.pdf", "print-specs.txt"]);
    const notes = new TextDecoder().decode(paired["print-specs.txt"]);
    expect(notes).toContain("Café");
    expect(notes).toContain("8 x 5 in | Bleed: 0.125 in per side");
    expect(notes).toContain(new Date(approval.approvedAt).toISOString());
    expect(notes).toContain("approved-mask.pdf: matching White Ink mask");
    expect(notes).not.toContain("overprinting");
    for (const name of ["approved.pdf", "approved-mask.pdf"]) {
      const hash = Buffer.from(await crypto.subtle.digest("SHA-256", paired[name] as Uint8Array<ArrayBuffer>)).toString("hex");
      expect(notes).toContain(`${hash}  ${name}`);
    }
  });

  it("does not silently accept a missing or substituted printer sheet", async () => {
    const files = unzipSync(await archive());
    files["print-specs.txt"] = strToU8("Do not use White Ink");
    await expect(readApprovedProof(zipSync(files), approval, signal())).rejects.toThrow(/print specifications/);
    delete files["print-specs.txt"];
    await expect(readApprovedProof(zipSync(files), approval, signal())).rejects.toThrow(/print specifications/);
  });

  it("never saves a handoff with a specification sheet over the reader limit", async () => {
    await expect(proofArchive({ art }, approval, { ...handoff, title: "é".repeat(32768) }, signal())).rejects.toThrow(/64 KiB/);
  });

  it.each([
    { approvedAt: approval.approvedAt + 1 }, { artwork: "b".repeat(64) }, { dpi: 600 },
    { bleedIn: 0.1 }, { cmyk: true }, { profile: "f".repeat(64) }, { pair: true },
  ])("rejects an archive from a different saved approval: %j", async change => {
    await expect(readApprovedProof(await archive(), { ...approval, ...change }, signal())).rejects.toThrow(/does not match/);
  });

  it.each(["approved.pdf", "approved-mask.pdf"])("refuses substituted bytes in %s", async name => {
    const files = unzipSync(await archive(true));
    files[name] = strToU8("%PDF-1.7\nsubstituted\n%%EOF");
    await expect(readApprovedProof(zipSync(files), { ...approval, pair: true }, signal())).rejects.toThrow(/hash check/);
  });

  it("requires the complete pair and exact hash manifest, including no unaccounted mask", async () => {
    const pair = unzipSync(await archive(true));
    delete pair["approved-mask.pdf"];
    await expect(readApprovedProof(zipSync(pair), { ...approval, pair: true }, signal())).rejects.toThrow(/incomplete/);
    const single = unzipSync(await archive());
    single["approved-mask.pdf"] = mask;
    await expect(readApprovedProof(zipSync(single), approval, signal())).rejects.toThrow(/incomplete/);
    const extraHash = replaceMetadata(unzipSync(await archive()), record => { (record.sha256 as Record<string, string>)["other.pdf"] = "0".repeat(64); });
    await expect(readApprovedProof(extraHash, approval, signal())).rejects.toThrow(/incomplete/);
  });

  it("does not accept malformed metadata or a non-PDF with a matching hash", async () => {
    const files = unzipSync(await archive());
    files["approval.json"] = strToU8("null");
    await expect(readApprovedProof(zipSync(files), approval, signal())).rejects.toThrow(/does not match/);
    files["approval.json"] = strToU8("{");
    await expect(readApprovedProof(zipSync(files), approval, signal())).rejects.toThrow(/record is invalid/);
    const notPdf = strToU8("not a PDF");
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", notPdf)), b => b.toString(16).padStart(2, "0")).join("");
    files["approved.pdf"] = notPdf;
    delete files["print-specs.txt"];
    files["approval.json"] = strToU8(JSON.stringify({ ...approval, sha256: { "approved.pdf": hash } }));
    await expect(readApprovedProof(zipSync(files), approval, signal())).rejects.toThrow(/incomplete/);
  });

  it("refuses cancellation before touching an archive", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readApprovedProof(new Uint8Array(), approval, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("bounded proof ZIP boundary", () => {
  it("accepts deflated archives as well as original stored archives", async () => {
    const files = unzipSync(await archive(true));
    expect(readApprovalZip(zipSync(files, { level: 6 }))).toEqual(files);
  });

  it.each(["../approved.pdf", "/approved.pdf", "approved.PDF", "other.json"])("refuses an unexpected path %s", async path => {
    const files = unzipSync(await archive());
    files[path] = files["approved.pdf"];
    delete files["approved.pdf"];
    expect(() => readApprovalZip(zipSync(files))).toThrow(/malformed or unsafe/);
  });

  it("rejects a truncated directory and trailing bytes", async () => {
    const bytes = await archive();
    expect(() => readApprovalZip(bytes.subarray(0, bytes.length - 1))).toThrow(/malformed or unsafe/);
    const extra = new Uint8Array(bytes.length + 1);
    extra.set(bytes);
    expect(() => readApprovalZip(extra)).toThrow(/malformed or unsafe/);
  });

  it("rejects declared oversized metadata before inflation", async () => {
    const bytes = await archive();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let directory = view.getUint32(bytes.length - 6, true);
    while (new TextDecoder().decode(bytes.subarray(directory + 46, directory + 46 + view.getUint16(directory + 28, true))) !== "approval.json")
      directory += 46 + view.getUint16(directory + 28, true) + view.getUint16(directory + 30, true) + view.getUint16(directory + 32, true);
    view.setUint32(directory + 24, 65537, true);
    expect(() => readApprovalZip(bytes)).toThrow(/up to 256 MiB/);
  });

  it("counts real DEFLATE output when both size headers lie", async () => {
    const files = unzipSync(await archive());
    const bytes = zipSync(files, { level: 6 });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const directory = view.getUint32(bytes.length - 6, true);
    const offset = view.getUint32(directory + 42, true);
    view.setUint32(directory + 24, 1, true);
    view.setUint32(offset + 22, 1, true);
    expect(() => readApprovalZip(bytes)).toThrow(/up to 256 MiB/);
  });
});

describe("honest screen pixel comparison", () => {
  it("reports the actual changed pixel and bounding region without altering its inputs", () => {
    const before = solid(4, 3);
    const after = solid(4, 3);
    after.data.set([0, 0, 0, 255], (1 * 4 + 2) * 4);
    const result = compareProofPixels(before, after);
    expect(result.changed).toBe(1);
    expect(result.bounds).toEqual({ left: 2, top: 1, right: 3, bottom: 2 });
    expect(result.data.subarray((1 * 4 + 2) * 4, (1 * 4 + 2) * 4 + 4)).toEqual(new Uint8ClampedArray([160, 0, 100, 255]));
    expect(before.data).toEqual(solid(4, 3).data);
    expect(after.data[(1 * 4 + 2) * 4]).toBe(0);
  });

  it("finds art beneath a white flood and ink-only changes, counting overlap once", () => {
    const before = solid(4, 1);
    const after = solid(4, 1);
    const inkBefore = solid(4, 1, [255, 0, 255, 255]);
    const inkAfter = solid(4, 1, [255, 0, 255, 255]);
    after.data[0] = after.data[4] = 0;
    inkAfter.data[5] = inkAfter.data[9] = 255;
    const result = compareProofPixels(before, after, { before: inkBefore.data, after: inkAfter.data });
    expect(result.changed).toBe(3);
    expect(result.bounds).toEqual({ left: 0, top: 0, right: 3, bottom: 1 });
  });

  it("does not lose ink additions or removals when only one output has an isolated White Ink layer", () => {
    const art = solid(3, 1);
    const ink = solid(3, 1);
    ink.data.set([255, 0, 255, 255], 4);
    for (const layers of [{ before: ink.data }, { after: ink.data }]) {
      const result = compareProofPixels(art, art, layers);
      expect(result.changed).toBe(1);
      expect(result.bounds).toEqual({ left: 1, top: 0, right: 2, bottom: 1 });
    }
  });

  it("distinguishes a resized blank page from stretched identical artwork", () => {
    const result = compareProofPixels(solid(2, 2), solid(3, 2));
    expect(result.changed).toBe(2);
    expect(result.bounds).toEqual({ left: 2, top: 0, right: 3, bottom: 2 });
    expect([result.width, result.height]).toEqual([3, 2]);
  });

  it.each(["added", "removed"])("marks even blank mask pixels when a mask is %s", direction => {
    const page = solid(3, 2);
    const result = compareProofPixels(direction === "removed" ? page : undefined, direction === "added" ? page : undefined);
    expect(result.changed).toBe(6);
    expect(result.bounds).toEqual({ left: 0, top: 0, right: 3, bottom: 2 });
  });

  it("does not invent a difference on unchanged pages", () => {
    const result = compareProofPixels(solid(3, 2), solid(3, 2));
    expect(result.changed).toBe(0);
    expect(result.bounds).toBeNull();
  });
});

describe("frozen current output", () => {
  it("uses both exact PDFs emitted by the job", async () => {
    expect(await buildProofOutput(job(true), true, signal())).toEqual({ art, mask });
  });

  it("refuses an incomplete or unexpectedly paired job instead of showing a partial comparison", async () => {
    await expect(buildProofOutput(job(), true, signal())).rejects.toThrow(/incomplete/);
    await expect(buildProofOutput(job(true), false, signal())).rejects.toThrow(/incomplete/);
  });

  it("does not return a current proof after cancellation between plates", async () => {
    const controller = new AbortController();
    const interrupted: BatchExportJob = { ...job(), async *build() {
      yield { suffix: ".pdf", bytes: art };
      controller.abort();
      yield { suffix: "-mask.pdf", bytes: mask };
    } };
    await expect(buildProofOutput(interrupted, true, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
