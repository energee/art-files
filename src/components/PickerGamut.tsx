import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { useTranslation } from "@/i18n";
import type { PrinterGamut } from "@/printerGamut";
import { loadPrinterProfile } from "@/printerProfiles";
import type { RenderSettings } from "@/settings";
import type { Fill } from "@/types";

type Selection = NonNullable<RenderSettings["printerProfile"]>;
export const PickerProfile = createContext<Selection | undefined>(undefined);

// Share one lazy map between fill and stroke, without keeping old profiles alive.
const maps = new WeakMap<Selection, Promise<PrinterGamut>>();
function gamutFor(profile: Selection) {
  let pending = maps.get(profile);
  if (!pending) {
    pending = Promise.all([import("@/printerGamut"), loadPrinterProfile(profile)])
      .then(([{ createPrinterGamut }, file]) => createPrinterGamut(file));
    maps.set(profile, pending);
    pending.catch(() => maps.delete(profile));
  }
  return pending;
}

export function PickerGamut({ fill }: { fill: Fill }) {
  const profile = useContext(PickerProfile);
  return profile && fill !== "none" && fill.startsWith("#")
    ? <GamutStatus key={profile.id} profile={profile} hex={fill as `#${string}`} /> : null;
}

function GamutStatus({ profile, hex }: { profile: Selection; hex: `#${string}` }) {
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
    <div ref={row} className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" title={t("Stripes mark colors outside the printer gamut.")}>
      <span role="status" className="flex shrink-0 items-center gap-1">
        {map === undefined && t("Checking gamut…")}
        {map === null && t("Gamut unavailable")}
        {outside === true && <><TriangleAlert aria-hidden="true" className="size-3.5 text-amber-600 dark:text-amber-400" />{t("Out of gamut")}</>}
        {outside === false && <><Check aria-hidden="true" className="size-3.5" />{t("In gamut")}</>}
      </span>
      <span className="ml-auto truncate" title={profile.name}>{profile.name}</span>
    </div>
  );
}
