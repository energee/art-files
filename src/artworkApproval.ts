import { strFromU8, strToU8, zipSync } from "fflate";
import { PORTABLE_PROJECT_CAP, PROOF_METADATA_CAP, readPortableZip } from "@/portableZip";
import type { CustomFile, LoadedRaster } from "@/assets/io";
import { TRIM } from "@/layout";
import type { FontFamilyId } from "@/fontCatalog";
import { t } from "@/i18n";
import type { Layer, PrintApproval } from "@/model/layers";
import type { PlanAssets } from "@/plan";
import { readPrinterProfile } from "@/printerProfiles";
import { planOutput, type PlannedOutput } from "@/printPlan";
import type { RenderSettings } from "@/settings";

export type ApprovalSettings = Pick<RenderSettings, "dpi" | "bleedIn" | "cmykPdf" | "printerProfile">;
export interface ApprovalInput {
  drawLayers: Layer[];
  family: FontFamilyId;
  liveImages: Record<string, CustomFile>;
  texture: LoadedRaster | null;
  mask: LoadedRaster | null;
  planAssets: () => PlanAssets;
  output?: PlannedOutput;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Assets are immutable. Edits and Undo reuse the original bytes, so never
// rehash a press-sized raster on each keystroke or keep a closed tab alive.
const hashes = new WeakMap<Uint8Array, Promise<string>>();
function assetHash(bytes: Uint8Array) {
  let pending = hashes.get(bytes);
  if (!pending) {
    pending = digest(bytes).catch(error => { hashes.delete(bytes); throw error; });
    hashes.set(bytes, pending);
  }
  return pending;
}

/** Fingerprint what goes to press, not the .label container. Unused variants,
 * field names, timestamps and newly minted file/asset IDs are not print edits.
 * Compare real face bytes and pixels' source files, not paths or thumbnails. */
export async function printSignature(input: ApprovalInput, settings: ApprovalSettings, pair: boolean): Promise<Omit<PrintApproval, "approvedAt">> {
  const { family, drawLayers, liveImages, texture, mask } = input;
  const { dpi, bleedIn, cmykPdf: cmyk, printerProfile } = settings;
  const { items, packs } = input.output ?? await planOutput({ dpi, bleedIn }, input.planAssets(), family, drawLayers);
  const output = [];
  for (const item of items) {
    const { id: _id, ...ink } = item;
    if (ink.kind === "page" || ink.kind === "image") {
      const image = ink.asset && liveImages[ink.asset]?.image;
      const bytes = ink.kind === "page" ? (ink.role === "background" ? texture : mask)?.bytes
        : image && image.kind !== "svg" ? image.bytes : undefined;
      if (!bytes) throw new Error(t("Missing artwork. Attach the image or turn this layer off."));
      ink.asset = await assetHash(bytes);
    } else if (ink.kind === "text") {
      const { fontFamily, ...text } = ink;
      output.push({ ...text, font: await assetHash(packs[fontFamily ?? family][ink.face]) });
      continue;
    } else if (ink.kind === "barcode" && ink.digits.length) {
      output.push({ ...ink, font: await assetHash(packs[family].regular) });
      continue;
    }
    output.push(ink);
  }
  const artwork = await digest(strToU8(JSON.stringify(output)));
  const profile = cmyk && printerProfile ? await digest((await readPrinterProfile(printerProfile)).bytes) : undefined;
  return { artwork, dpi, bleedIn, cmyk, pair, ...(profile && { profile }) };
}

export function approvalDifference(approved: PrintApproval, current: Omit<PrintApproval, "approvedAt">): string | null {
  const settingsChanged = approved.dpi !== current.dpi || approved.bleedIn !== current.bleedIn
    || approved.cmyk !== current.cmyk || approved.profile !== current.profile || approved.pair !== current.pair;
  if (approved.artwork !== current.artwork || settingsChanged) return t("Artwork or print settings have changed since approval. This output is not approved.");
  return null;
}

export type ApprovedProof = { art: Uint8Array; mask?: Uint8Array };

/** The label is the authority for the approval, the archive for its PDF bytes.
 * Hashes detect damaged/substituted PDFs, not who approved or signed them. */
export async function readApprovedProof(bytes: Uint8Array, approval: PrintApproval, signal: AbortSignal): Promise<ApprovedProof> {
  signal.throwIfAborted();
  const files = readPortableZip(bytes, "proof");
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(strFromU8(files["approval.json"]));
  } catch {
    throw new Error(t("The artwork approval record is invalid."));
  }
  const fields = ["approvedAt", "artwork", "dpi", "bleedIn", "cmyk", "profile", "pair"] as const;
  if (!record || typeof record !== "object" || fields.some(field => record[field] !== approval[field]))
    throw new Error(t("This proof ZIP does not match this label's saved approval."));
  const names = approval.pair ? ["approved.pdf", "approved-mask.pdf"] : ["approved.pdf"];
  const sheet = files["print-specs.txt"];
  if (sheet || record.sheetSha256 !== undefined) {
    if (!sheet?.length || await digest(sheet) !== record.sheetSha256)
      throw new Error(t("The print specifications are missing or do not match this proof."));
    signal.throwIfAborted();
  }
  const sha256 = record.sha256;
  if (!sha256 || typeof sha256 !== "object" || Array.isArray(sha256)
    || Object.keys(sha256).length !== names.length
    || Object.keys(files).length !== names.length + (sheet ? 2 : 1))
    throw new Error(t("The print proof is incomplete."));
  for (const name of names) {
    const hash = (sha256 as Record<string, unknown>)[name];
    if (!files[name] || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)
      || strFromU8(files[name].subarray(0, 5)) !== "%PDF-")
      throw new Error(t("The print proof is incomplete."));
    if (await digest(files[name]) !== hash)
      throw new Error(t("The approved proof PDF failed its file hash check."));
    signal.throwIfAborted();
  }
  return { art: files["approved.pdf"], ...(approval.pair && { mask: files["approved-mask.pdf"] }) };
}

type Handoff = { title: string; profileName?: string; recommendations: string[]; verified: string[] };

/** Stable plain text for the printer, without local paths, editable files or
 * unapplied variants. Keep the exact checked PDF bytes for repeat runs. */
export async function proofArchive(proof: ApprovedProof, approval: PrintApproval, details: Handoff, signal: AbortSignal) {
  signal.throwIfAborted();
  if (approval.pair !== !!proof.mask) throw new Error(t("The print proof is incomplete."));
  const files: Record<string, Uint8Array> = { "approved.pdf": proof.art };
  if (proof.mask) files["approved-mask.pdf"] = proof.mask;
  const sha256: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(files)) {
    sha256[name] = await digest(bytes);
    signal.throwIfAborted();
  }
  const sheet = strToU8([
    "CAPTIVA / PRINT SPECIFICATIONS",
    `Label: ${JSON.stringify(details.title)}`,
    `Revision: ${approval.artwork.slice(0, 12)} / ${new Date(approval.approvedAt).toISOString()}`,
    `Trim: ${TRIM.w / 72} x ${TRIM.h / 72} in | Bleed: ${approval.bleedIn} in per side`,
    `Output: ${approval.dpi} dpi | ${approval.cmyk ? "CMYK" : "RGB"}`,
    ...(approval.profile ? [`ICC: ${JSON.stringify(details.profileName)} (SHA-256 ${approval.profile})`] : []),
    "", "PRINT FILES",
    ...(approval.pair
      ? ["approved.pdf: process artwork", "approved-mask.pdf: matching White Ink mask (blue = white ink, white = knockout). Use both files."]
      : ["approved.pdf: process artwork and overprinting White Ink spot plate. No separate mask."]),
    "", "CODE CHECKS / PROCESS PDF",
    ...(details.verified.length ? details.verified : ["No enabled barcode or QR layers with a value."]),
    "Codes inside imported images are not checked. Scan a physical proof at print size on the intended stock.",
    "", "PREFLIGHT RECOMMENDATIONS",
    ...(details.recommendations.length ? details.recommendations.map(note => JSON.stringify(note)) : ["None reported."]),
    "", "FILE CHECKS / SHA-256",
    ...Object.entries(sha256).map(([name, hash]) => `${hash}  ${name}`), "",
  ].join("\n"));
  if (sheet.length > PROOF_METADATA_CAP) throw new Error(t("The print specifications exceed 64 KiB. Shorten the label or code values."));
  files["print-specs.txt"] = sheet;
  const sheetSha256 = await digest(sheet);
  signal.throwIfAborted();
  files["approval.json"] = strToU8(JSON.stringify({ ...approval, sha256, sheetSha256 }, null, 2));
  const zip = zipSync(files, { level: 0 });
  if (zip.length > PORTABLE_PROJECT_CAP)
    throw new Error(t("Choose an approved proof ZIP up to 256 MiB, with PDFs up to 128 MiB each."));
  return zip;
}
