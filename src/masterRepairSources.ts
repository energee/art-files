import { t } from "@/i18n";
import type { MasterHealthReport } from "@/masterHealth";

const sources = new WeakMap<MasterHealthReport, () => Promise<Uint8Array>>();
const digest = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)).join(",");

/** Keep only permission-bearing readers and a digest, never every checked archive. */
export async function rememberHealthRepairSource(report: MasterHealthReport, bytes: Uint8Array, read: () => Promise<Uint8Array>): Promise<void> {
  const expected = await digest(bytes);
  sources.set(report, async () => {
    const next = await read();
    if (await digest(next) !== expected) throw new Error(t("The checked file changed. Check it again before repairing."));
    return next;
  });
}

export function healthRepairSource(report: MasterHealthReport): (() => Promise<Uint8Array>) | undefined {
  return sources.get(report);
}
