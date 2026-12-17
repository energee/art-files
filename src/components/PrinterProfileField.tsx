// PrinterProfileField.tsx — Output settings' printer ICC profile: import,
// validate, store, replace and remove.
import { useEffect, useId, useRef, useState } from "react";
import { createPrinterTransform, MAX_PROFILE_BYTES } from "@/icc";
import { fileAsset, openThrough, readTarget } from "@/files";
import { useTranslation } from "@/i18n";
import { notify } from "@/notify";
import { deletePrinterProfile, savePrinterProfile, type ProfileSelection } from "@/printerProfiles";
import { COARSE, useMedia } from "@/usePhoneLayout";
import { Button } from "./ui/button";


/** Keyed by the current selection in RenderSettings so changes from another
 *  window, disabling CMYK, and unmounting all cancel an outstanding import. */
export function PrinterProfileField({ value, onChange }: {
  value: ProfileSelection | undefined;
  onChange: (value: ProfileSelection | undefined) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const coarse = useMedia(COARSE);
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { sequence.current++; }, []);
  // Choosing the same file again can't fix this one, so say why.
  const tooLarge = t("Printer profile is too large. Choose a file up to 32 MB.");

  async function discard(selection: ProfileSelection) {
    try {
      await deletePrinterProfile(selection);
    } catch {
      notify.error(t("Could not remove stored printer profile. Check available storage and try again."));
    }
  }

  async function importProfile(token: number, read: () => Promise<{ name: string; bytes: Uint8Array }>) {
    let message = t("Could not read printer profile. Please choose the file again.");
    try {
      const profile = await read();
      if (token !== sequence.current) return;
      message = tooLarge;
      if (profile.bytes.byteLength > MAX_PROFILE_BYTES) throw new Error("ICC file is too large");
      message = t("Unsupported printer profile. Choose a CMYK ICC v2 or v4 file.");
      if (!/\.(icc|icm)$/i.test(profile.name)) throw new Error("Invalid ICC file");
      createPrinterTransform(profile);
      message = t("Could not save printer profile. Check available storage and try again.");
      const selection = await savePrinterProfile(profile);
      if (token !== sequence.current) {
        await discard(selection);
        return;
      }
      onChange(selection);
      if (value) await discard(value);
    } catch {
      if (token === sequence.current) notify.error(message);
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  }

  async function pick() {
    const token = ++sequence.current;
    setBusy(true);
    try {
      const label = t("Printer ICC profile");
      const target = await openThrough({
        filter: { name: label, extensions: ["icc", "icm"] },
        types: [{ description: label, accept: { "application/vnd.iccprofile": [".icc", ".icm"] } }],
      });
      if (token !== sequence.current) return;
      if (target === undefined) input.current?.click();
      else if (target) await importProfile(token, () => readTarget(target));
    } catch {
      if (token === sequence.current) notify.error(t("Could not read printer profile. Please choose the file again."));
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  }

  return <div className="flex flex-col gap-1" role="group" aria-labelledby={id} aria-busy={busy}>
    <div className="flex items-center justify-between gap-2">
      <span id={id} className="text-xs text-muted-foreground">{t("Printer ICC profile")}</span>
      <div className="flex items-center gap-1">
        <Button size="xs" variant="ghost" onClick={() => void pick()}>
          {value ? t("Replace profile…") : t("Import profile…")}
        </Button>
        {value && <Button size="xs" variant="ghost" aria-label={t("Remove profile")} onClick={() => {
          sequence.current++;
          setBusy(false);
          onChange(undefined);
          void discard(value);
        }}>{t("Remove")}</Button>}
      </div>
    </div>
    <span className="truncate text-xs" title={value?.name}>{value?.name ?? t("No printer profile")}</span>
    <p className="text-xs text-muted-foreground">{value
      ? t("Use Proof colors in the preview toolbar to compare.")
      : t("CMYK ICC v2/v4 for print and art PDFs.")}</p>
    <input ref={input} type="file" accept={coarse ? undefined : ".icc,.icm"} hidden
      aria-label={t("Printer ICC profile")} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        // Refuse before reading: the file is never loaded into memory.
        if (file.size > MAX_PROFILE_BYTES) {
          sequence.current++;
          setBusy(false);
          notify.error(tooLarge);
          return;
        }
        const token = ++sequence.current;
        setBusy(true);
        void importProfile(token, () => fileAsset(file));
      }} />
  </div>;
}
