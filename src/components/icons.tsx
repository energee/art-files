// icons.tsx — the app's own glyphs, for print concepts Lucide has no drawing
// for, and the one map from a layer to its icon. Generic actions (undo, lock,
// eye) stay on Lucide. The glyphs are drawn on Lucide's 24 grid with round
// caps and joins so they sit beside Lucide icons, at the 1.5 stroke index.css
// gives every Lucide icon. A solid shape always means the white ink plate.
import { Barcode, Image, QrCode, Type } from "lucide-react";
import type { ComponentType, ReactNode, SVGProps } from "react";
import type { Layer, LayerKind } from "@/model/layers";

/** Any icon the app draws: one of these glyphs or a Lucide icon. */
export type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** A glyph component from its drawing. Decorative unless the caller says
 *  otherwise: the control around it carries the name. */
function glyph(drawing: ReactNode): Icon {
  return function Glyph(props) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
        {drawing}
      </svg>
    );
  };
}

/** Metallic: the metal horns (Ted's pick, hand-metal-stroke-rounded). */
export const HandMetal = glyph(<>
  <path d="M18.5 11.5V5.75C18.5 4.7835 19.2835 4 20.25 4C21.2165 4 22 4.7835 22 5.75V12.8806C22 14.851 22 15.8362 21.803 16.649C21.1855 19.1965 19.1965 21.1855 16.649 21.803C15.8362 22 14.851 22 12.8806 22C11.7766 22 11.2246 22 10.7086 21.9227C9.11179 21.6833 7.64679 20.8993 6.56186 19.7034C6.21132 19.317 5.90513 18.8577 5.29275 17.9391L2.32229 13.4834C2.11214 13.1682 2 12.7978 2 12.419C2 11.3592 2.85916 10.5 3.91898 10.5H4.05489C4.65476 10.5 5.22468 10.7621 5.61507 11.2176L6.69842 12.4815C7.04487 12.8857 7.2181 13.0878 7.36248 13.1291C7.57238 13.1891 7.79697 13.1061 7.91726 12.9239C8 12.7985 8 12.5324 8 12" />
  <path d="M18.5 10.5V9.75C18.5 8.7835 17.7165 8 16.75 8C15.7835 8 15 8.7835 15 9.75V10.5" />
  <path d="M15 11.5V8.75C15 7.7835 14.2165 7 13.25 7C12.2835 7 11.5 7.7835 11.5 8.75V11" />
  <path d="M11.5 10V3.75C11.5 2.7835 10.7165 2 9.75 2C8.7835 2 8 2.7835 8 3.75V12" />
</>);

/** White ink underlay: an outlined sheet with the solid plate beneath it. */
export const WhiteInk = glyph(<>
  <path d="M12 3 21 8l-9 5-9-5z" />
  <path fill="currentColor" d="M3 13l9 5 9-5v3l-9 5-9-5z" />
</>);

/** The metallic mask: the white ink plate with a glint knocked out of it,
 *  where the bare metal shows. */
export const MetalMask = glyph(
  <path fill="currentColor" stroke="none" fillRule="evenodd"
    d="M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm6 2.5c.6 3.6 2.9 5.9 6.5 6.5-3.6.6-5.9 2.9-6.5 6.5-.6-3.6-2.9-5.9-6.5-6.5 3.6-.6 5.9-2.9 6.5-6.5z" />,
);

/** The background texture: a sheet filled with hatching. */
export const Texture = glyph(<>
  <rect x="3" y="3" width="18" height="18" rx="2" />
  <path d="M3.5 12.5l9-9M4 20 20 4M11.5 20.5l9-9" />
</>);

/** One can, from the side. */
export const Can = glyph(<>
  <path d="M8.5 3h7c0 1.5 1.5 2 1.5 3.5v11c0 1.5-1.5 2-1.5 3.5h-7c0-1.5-1.5-2-1.5-3.5v-11C7 5 8.5 4.5 8.5 3z" />
  <path d="M7.2 6.5h9.6" />
</>);

/** A four-pack, from above. */
export const FourPack = glyph(<>
  <circle cx="7.25" cy="7.25" r="3.25" />
  <circle cx="16.75" cy="7.25" r="3.25" />
  <circle cx="7.25" cy="16.75" r="3.25" />
  <circle cx="16.75" cy="16.75" r="3.25" />
</>);

/** One icon per layer kind, for the Layers rows, the inspector header and
 *  the Add layer menu. */
export const KIND_ICONS: Record<LayerKind, Icon> = {
  text: Type, image: Image, barcode: Barcode, qr: QrCode,
};

/** A layer's icon. The two page-art roles get their own, so the bottom rows
 *  read as "the texture" and "the metallic mask" rather than two pictures. */
export function layerIcon(layer: Layer): Icon {
  if (layer.kind === "image" && layer.role === "mask") return MetalMask;
  if (layer.kind === "image" && layer.role === "background") return Texture;
  return KIND_ICONS[layer.kind];
}
