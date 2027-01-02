// Frozen pre-v3 planner inputs. The old inspector and drag registry are gone.
import type { LabelConfig } from "../../src/types";

export function logoNudge(cfg: LabelConfig): number {
  return cfg.logo.offsetY ?? 0;
}

export type ElementId =
  | "name" | "styleLine" | "abv" | "description"
  | "volume" | "wordmark" | "logo" | "handleAddress" | "warning" | "storeCold"
  | "qr" | "barcode"
  | "collabLead" | "collabLeft" | "collabCenter"
  | `custom-${string}`;
