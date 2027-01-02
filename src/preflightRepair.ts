import { codeRepair } from "./codePreflight";
import type { Layer } from "./model/layers";
import type { PrintPreflightIssue } from "./printPreflight";

/** Proposals never mutate artwork. A missing font needs an operator's choice,
 * not a silent font fallback or a fabricated bold face. */
export function preflightRepair(issue: PrintPreflightIssue, layer: Layer): Partial<Layer> | null {
  switch (issue.code) {
    case "text-wrap-overflow": return layer.kind === "text" ? { width: Math.ceil(issue.requiredPt * 100) / 100 } : null;
    case "text-line-overlap": return layer.kind === "text" ? { leading: Math.ceil((issue.minimumLeading + 1e-7) * 100) / 100 } : null;
    case "small-text": {
      if (layer.kind !== "text") return null;
      const size = Math.ceil(layer.size * issue.minimumPt / issue.sizePt * 100) / 100;
      return size <= 300 ? { size } : null;
    }
    case "code-quiet-zone": case "code-obstruction": case "code-trim": case "code-contrast": case "code-destination":
      return codeRepair(issue, layer);
    default: return null;
  }
}
