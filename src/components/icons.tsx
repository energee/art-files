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

/** Metallic and white ink controls: artwork above the solid underlay plate. */
export const PlateStack = glyph(<>
  <path d="M12 3 21 8l-9 5-9-5z" />
  <path fill="currentColor" d="M3 13l9 5 9-5v3l-9 5-9-5z" />
</>);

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

/** One icon per layer kind, for the Layers rows and the Add layer menu. */
export const KIND_ICONS: Record<LayerKind, Icon> = {
  text: Type, image: Image, barcode: Barcode, qr: QrCode,
};

/** Masks share the plate glyph; page texture has its own instead of a picture. */
export function layerIcon(layer: Layer): Icon {
  if (layer.kind === "image" && (layer.role === "mask" || layer.role === "printMask")) return PlateStack;
  if (layer.kind === "image" && layer.role === "background") return Texture;
  return KIND_ICONS[layer.kind];
}
