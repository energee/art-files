import type { PrinterGamut } from "./printerGamut";
import { loadPrinterProfile } from "./printerProfiles";
import type { RenderSettings } from "./settings";

type Selection = NonNullable<RenderSettings["printerProfile"]>;

// The preview and both pickers use one lazy map. Replacing a profile creates
// a new selection even for the same filename, releasing the old map for GC.
const maps = new WeakMap<Selection, Promise<PrinterGamut>>();
export function gamutFor(profile: Selection) {
  let pending = maps.get(profile);
  if (!pending) {
    pending = Promise.all([import("./printerGamut"), loadPrinterProfile(profile)])
      .then(([{ createPrinterGamut }, file]) => createPrinterGamut(file));
    maps.set(profile, pending);
    pending.catch(() => maps.delete(profile));
  }
  return pending;
}
