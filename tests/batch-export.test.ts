import { unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { buildBatchArchive, type BatchExportJob, type BatchLabel } from "../src/batchExport";

const pdf = (text: string) => new TextEncoder().encode(text);
function label(id: number, name: string, build?: BatchExportJob["build"]): BatchLabel {
  return {
    id, title: name, warnings: [],
    job: { name, inspect: async () => [], release: () => {}, build: build ?? (async function* () { yield { suffix: ".pdf", bytes: pdf(name) }; }) },
  };
}

it("keeps colliding, case-equivalent and unsafe label names separate without losing PDF contents", async () => {
  const labels = [label(1, "Beer"), label(2, "beer"), label(3, "../Beer"), label(4, "CON"), label(5, "Beer-mask")];
  const result = await buildBatchArchive(labels, new AbortController().signal, () => {});
  const files = unzipSync(result.bytes!);
  expect(Object.keys(files)).toEqual([
    "Beer/Beer.pdf", "beer (2)/beer (2).pdf", ".._Beer/.._Beer.pdf", "_CON/_CON.pdf", "Beer-mask/Beer-mask.pdf",
  ]);
  expect(Object.values(files).map(bytes => new TextDecoder().decode(bytes))).toEqual(labels.map(entry => entry.title));
});

it("reports failed labels, retains a pair's completed art and continues with the remaining labels", async () => {
  const partial = label(1, "Pair", async function* () {
    yield { suffix: ".pdf", bytes: pdf("finished art") };
    throw new Error("Mask could not render");
  });
  const invalid: BatchLabel = { id: 2, title: "Invalid", warnings: [], error: "Invalid barcode" };
  const progress = vi.fn();
  const result = await buildBatchArchive([partial, invalid, label(3, "Next")], new AbortController().signal, progress);
  expect(Object.keys(unzipSync(result.bytes!))).toEqual(["Pair/Pair.pdf", "Next/Next.pdf"]);
  expect(result.labels).toMatchObject([
    { id: 1, files: ["Pair/Pair.pdf"], error: "Mask could not render", status: "failed" },
    { id: 2, files: [], error: "Invalid barcode", status: "failed" },
    { id: 3, files: ["Next/Next.pdf"], status: "completed" },
  ]);
  expect(progress).toHaveBeenLastCalledWith({ completed: 3, total: 3, title: "Next" });
});

it("cancels between plates, preserves the finished PDF and never starts another label", async () => {
  const controller = new AbortController();
  const next = vi.fn(async function* () { yield { suffix: ".pdf" as const, bytes: pdf("must not run") }; });
  const first = label(1, "First", async function* () {
    yield { suffix: ".pdf", bytes: pdf("finished") };
    controller.abort();
    yield { suffix: "-mask.pdf", bytes: pdf("cancelled mask") };
  });
  const result = await buildBatchArchive([first, label(2, "Next", next)], controller.signal, () => {});
  expect(result.cancelled).toBe(true);
  expect(Object.keys(unzipSync(result.bytes!))).toEqual(["First/First.pdf"]);
  expect(result.labels[0].error).toBeUndefined();
  expect(next).not.toHaveBeenCalled();
});

it("enforces the archive bound before adding a file, leaving a readable partial ZIP", async () => {
  const large = label(2, "Large", async function* () { yield { suffix: ".pdf", bytes: new Uint8Array(2048) }; });
  const result = await buildBatchArchive([label(1, "Small"), large, label(3, "Last")], new AbortController().signal, () => {}, 800);
  expect(result.bytes!.byteLength).toBeLessThanOrEqual(800);
  expect(Object.keys(unzipSync(result.bytes!))).toEqual(["Small/Small.pdf", "Last/Last.pdf"]);
  expect(result.labels[1].error).toContain("128 MiB limit");
});

it("retries only failures, preserves completed art bytes, and reserves colliding names across attempts", async () => {
  let maskFailed = false;
  const built: string[] = [];
  const pair = label(1, "Beer-mask", async function* (_signal, completed) {
    if (!completed?.has(".pdf")) { built.push("art"); yield { suffix: ".pdf", bytes: pdf("original art") }; }
    built.push("mask");
    if (!maskFailed) { maskFailed = true; throw new Error("retry mask"); }
    yield { suffix: "-mask.pdf", bytes: pdf("retried mask") };
  });
  const success = vi.fn(async function* () { yield { suffix: ".pdf" as const, bytes: pdf("keep success") }; });
  const labels = [pair, label(2, "beer-mask", success)];
  const first = await buildBatchArchive(labels, new AbortController().signal, () => {});
  const retried = await buildBatchArchive(labels, new AbortController().signal, () => {}, undefined, { previous: first });
  const files = unzipSync(retried.bytes!);
  expect(Object.keys(files)).toEqual([
    "Beer-mask/Beer-mask.pdf", "beer-mask (2)/beer-mask (2).pdf", "Beer-mask/Beer-mask-mask.pdf",
  ]);
  expect(new TextDecoder().decode(files["Beer-mask/Beer-mask.pdf"])).toBe("original art");
  expect(new TextDecoder().decode(files["Beer-mask/Beer-mask-mask.pdf"])).toBe("retried mask");
  expect(new TextDecoder().decode(files["beer-mask (2)/beer-mask (2).pdf"])).toBe("keep success");
  expect(built).toEqual(["art", "mask", "mask"]);
  expect(success).toHaveBeenCalledTimes(1);
  expect(retried.labels.map(entry => [entry.status, entry.attempts])).toEqual([["completed", 2], ["completed", 1]]);
});

it("counts retained successes against the retry limit and preserves them if retry is cancelled", async () => {
  let fail = true;
  const failed = label(1, "Retry", async function* () {
    if (fail) throw new Error("transient");
    yield { suffix: ".pdf", bytes: new Uint8Array(600) };
  });
  const labels = [failed, label(2, "Keep")];
  const first = await buildBatchArchive(labels, new AbortController().signal, () => {}, 800);
  fail = false;
  const retry = await buildBatchArchive(labels, new AbortController().signal, () => {}, 800, { previous: first });
  expect(retry.bytes!.byteLength).toBeLessThanOrEqual(800);
  expect(Object.keys(unzipSync(retry.bytes!))).toEqual(["Keep/Keep.pdf"]);
  expect(retry.labels[0].status).toBe("failed");
  const controller = new AbortController();
  controller.abort();
  const cancelled = await buildBatchArchive(labels, controller.signal, () => {}, 800, { previous: first });
  expect(Object.keys(unzipSync(cancelled.bytes!))).toEqual(["Keep/Keep.pdf"]);
  expect(cancelled.labels[0].attempts).toBe(1);
});

it("fails closed for missing or stale approval and excludes retained PDFs whose approval became stale", async () => {
  let approved = true;
  const current = label(1, "Approved");
  current.job!.approved = async () => approved;
  const never = vi.fn(async function* () { yield { suffix: ".pdf" as const, bytes: pdf("must not export") }; });
  const unapproved = label(2, "Unapproved", never);
  const first = await buildBatchArchive([current, unapproved], new AbortController().signal, () => {}, undefined, { approvedOnly: true });
  expect(Object.keys(unzipSync(first.bytes!))).toEqual(["Approved/Approved.pdf"]);
  expect(first.labels[1].status).toBe("skipped");
  expect(never).not.toHaveBeenCalled();
  approved = false;
  const next = await buildBatchArchive([current, unapproved], new AbortController().signal, () => {}, undefined, { approvedOnly: true, previous: first });
  expect(next.bytes).toBeNull();
  expect(next.labels.every(entry => entry.status === "skipped")).toBe(true);
});

it("offers no empty ZIP when all labels fail or cancellation precedes the first build", async () => {
  const invalid: BatchLabel = { id: 1, title: "Invalid", warnings: [], error: "Missing required text" };
  const result = await buildBatchArchive([invalid], new AbortController().signal, () => {});
  expect(result.bytes).toBeNull();
  expect(result.labels[0].error).toBe("Missing required text");
  const controller = new AbortController();
  controller.abort();
  const skipped = await buildBatchArchive([label(1, "Skipped")], controller.signal, () => {});
  expect(skipped).toMatchObject({ bytes: null, labels: [{ id: 1, status: "cancelled", files: [] }], cancelled: true });
});
