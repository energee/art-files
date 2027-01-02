import { bytesPart } from "@/filePickers";

/** Content identity without retaining another potentially large archive. */
export type FileVersion = { digest: string; modifiedAt: number | null };
export type FileBaseline = FileVersion | number | undefined;

export async function fileVersion(bytes: Uint8Array, modifiedAt: number | null): Promise<FileVersion> {
  const digest = await crypto.subtle.digest("SHA-256", bytesPart(bytes));
  return { digest: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""), modifiedAt };
}
