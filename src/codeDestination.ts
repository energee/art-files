import { t } from "@/i18n";
import { machineName } from "./qr";
import { titleOf } from "./model/resolveLayers";
import type { Layer, QrLayer } from "./model/layers";

export type DestinationReview = { status: "suspicious" | "indeterminate"; message: string };

/** Offline semantics only. Non-web payloads (Wi-Fi, contact cards, plain data)
 * are not destinations. A successful decode says nothing about a web page. */
export function reviewCodeDestination(layer: QrLayer, layers: readonly Layer[]): DestinationReview | null {
  const value = layer.value.trim();
  if (!/^https?:/i.test(value)) return null;
  let url: URL;
  try { url = new URL(value); }
  catch { return { status: "suspicious", message: t("The QR web address is malformed. Review its destination; it will not be rewritten.") }; }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const placeholder = /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test)$/.test(host);
  const local = /(?:^|\.)(?:localhost|local)$/.test(host) || host.startsWith("127.") && /^\d+(\.\d+){3}$/.test(host)
    || host === "[::1]" || host === "[::]" || host === "0.0.0.0";
  if (url.username || url.password || placeholder || local) {
    return { status: "suspicious", message: t("The QR uses a placeholder, local address or embedded credentials. Review its destination; it will not be rewritten.") };
  }
  const product = url.pathname.match(/\/(?:beers?|products?)\/([^/]*)\/?$/i);
  if (!product) return null;
  const expected = machineName(titleOf(layers as Layer[]));
  let actual: string;
  try { actual = decodeURIComponent(product[1]); }
  catch { return { status: "suspicious", message: t("The QR web address is malformed. Review its destination; it will not be rewritten.") }; }
  if (expected && actual.toLowerCase() !== expected) {
    return { status: "suspicious", message: t("The QR product slug “{{actual}}” does not match the label name “{{expected}}”. Confirm the intended destination; it will not be rewritten.", { actual, expected }) };
  }
  return { status: "indeterminate", message: t("Product destination is indeterminate offline. Open the address and confirm the intended product before approval; decoding is not a destination guarantee.") };
}
