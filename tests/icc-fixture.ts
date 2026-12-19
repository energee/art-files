// icc-fixture.ts — the CMYK printer profile the colour tests share.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrinterProfile } from "../src/icc";

/** Use the separation tests' Ghostscript installation, not a bundled press profile. */
export function printerProfile(): PrinterProfile {
  const dir = execFileSync("gs", ["-q", "-dNODISPLAY", "-c", "currentuserparams /ICCProfilesDir get print quit"], { encoding: "utf8" });
  const name = "default_cmyk.icc";
  return { name, bytes: readFileSync(join(dir.trim(), name)) };
}
