// PickerGamut.tsx — the HEX picker's gamut row: In gamut / Out of gamut for
// the selected printer profile, the plane's stripes and a suggested swatch.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import type { PrinterGamut } from "@/printerGamut";
import { gamutFor } from "@/profileGamut";
import type { ProfileSelection } from "@/printerProfiles";
import type { Fill } from "@/types";

export const PickerProfile = createContext<ProfileSelection | undefined>(undefined);

type Apply = (fill: Fill) => void;

export function PickerGamut({ fill, onApply }: { fill: Fill; onApply: Apply }) {
  const profile = useContext(PickerProfile);
  return profile && fill !== "none" && fill.startsWith("#")
    ? <GamutStatus key={profile.id} profile={profile} hex={fill as `#${string}`} onApply={onApply} /> : null;
}

function GamutStatus({ profile, hex, onApply }: { profile: ProfileSelection; hex: `#${string}`; onApply: Apply }) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<PrinterGamut | null>();
  useEffect(() => {
    let current = true;
    gamutFor(profile).then((result) => { if (current) setMap(result); }, () => { if (current) setMap(null); });
    return () => { current = false; };
  }, [profile]);

  useEffect(() => {
    if (!map) return;
    const picker = row.current!.parentElement!;
    const plane = picker.querySelector<HTMLElement>(".react-colorful__saturation")!;
    const hue = picker.querySelector(".react-colorful__hue [aria-valuenow]")!;
    // A grey selection has no hue in HEX, but the slider still has one.
    // Follow the slider itself, not every saturation or brightness drag.
    const canvas = document.createElement("canvas");
    canvas.width = 132;
    canvas.height = 68;
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    const draw = () => {
      map.paintMask(Number(hue.getAttribute("aria-valuenow")), image);
      ctx.putImageData(image, 0, 0);
      plane.style.setProperty("--gamut-mask", `url(${canvas.toDataURL()})`);
    };
    draw();
    const observer = new MutationObserver(draw);
    observer.observe(hue, { attributeFilter: ["aria-valuenow"] });
    return () => {
      observer.disconnect();
      plane.style.removeProperty("--gamut-mask");
    };
  }, [map]);

  const outside = map?.outside(hex);
  return (
    <div ref={row} className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground" title={t("Stripes mark colors outside the printer gamut.")}>
      <div className="min-w-0">
        <span role="status" className="flex items-center gap-1">
          {map === undefined && t("Checking gamut…")}
          {map === null && t("Gamut unavailable")}
          {outside === true && <><TriangleAlert aria-hidden="true" className="size-3.5 text-amber-600 dark:text-amber-400" />{t("Out of gamut")}</>}
          {outside === false && <><Check aria-hidden="true" className="size-3.5" />{t("In gamut")}</>}
        </span>
        <span className="block truncate" title={profile.name}>{profile.name}</span>
      </div>
      {outside && map && <Suggestion key={hex} map={map} hex={hex} onApply={onApply} />}
    </div>
  );
}

function Suggestion({ map, hex, onApply }: { map: PrinterGamut; hex: `#${string}`; onApply: Apply }) {
  const { t } = useTranslation();
  const [match, setMatch] = useState<`#${string}`>();
  // Wait for the drag to settle. Keying by HEX removes the old button immediately.
  useEffect(() => {
    const timer = setTimeout(() => setMatch(map.suggest(hex)), 100);
    return () => clearTimeout(timer);
  }, [map, hex]);
  if (!match) return null;
  const label = t("Use suggested in-gamut color {{color}}", { color: match });
  return (
    <Button type="button" variant="outline" size="xs" title={label} aria-label={label}
      className="gap-1.5 px-1.5 font-mono text-foreground" onClick={(e) => {
        // Applying makes the colour printable, which removes this button.
        // Keep focus in the picker instead of letting it fall to <body>.
        const picker = e.currentTarget.closest<HTMLElement>('[role="dialog"]');
        onApply(match);
        picker?.focus();
      }}>
      <span aria-hidden="true" className="size-4 rounded-sm border border-foreground/15" style={{ background: match }} />
      {match}
    </Button>
  );
}
