// profileGamut.ts — the one lazily built gamut map (printerGamut.ts) for the
// selected printer profile, shared by the preview's Gamut warning and every
// HEX picker.
import type { PrinterGamut } from "./printerGamut";
import { readPrinterProfile, type ProfileSelection } from "./printerProfiles";

// Keyed by the stored profile's id, not the selection object: a storage
// event mints a new { id, name } for the same profile. Replacing a profile
// gives a new id, which drops the old map.
let cached: { id: string; pending: Promise<PrinterGamut> } | undefined;
export function gamutFor(profile: ProfileSelection): Promise<PrinterGamut> {
  if (cached?.id === profile.id) return cached.pending;
  const pending = Promise.all([import("./printerGamut"), readPrinterProfile(profile)])
    .then(([{ createPrinterGamut }, file]) => createPrinterGamut(file));
  const entry = { id: profile.id, pending };
  cached = entry;
  pending.catch(() => { if (cached === entry) cached = undefined; });
  return pending;
}
