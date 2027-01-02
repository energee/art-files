// tauri-capabilities.test.ts — the desktop app must be able to re-read a
// .master it previously applied, write back to .label/.master paths that did
// not come from a dialog (Finder/argv opens, remembered masters), reach files
// inside hidden folders, and Open Master must use the native dialog so the
// index stores a real path rather than a basename. The window also enforces
// a content security policy that keeps it to its own bundled code. Its macOS
// overlay title bar needs the window to start a drag and to zoom on a
// double-click, and keeps naming the window after the document. Its Liquid
// Glass background needs a transparent window and the theme pinned on it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const caps = JSON.parse(readFileSync("src-tauri/capabilities/default.json", "utf8")) as {
  permissions: Array<string | { identifier: string; allow?: { path: string }[] }>;
};
const tauriConf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as {
  plugins?: { fs?: { requireLiteralLeadingDot?: boolean } };
  app: {
    security: { csp: string | null };
    macOSPrivateApi?: boolean;
    windows: Array<{ label: string; titleBarStyle?: string; hiddenTitle?: boolean; transparent?: boolean; windowEffects?: { effects: string[] } }>;
  };
};

/** Glob paths a scoped fs permission allows, across every entry for it;
 *  [] when missing or unscoped. */
function scopedPaths(identifier: string): string[] {
  return caps.permissions.flatMap((p) =>
    typeof p === "object" && p.identifier === identifier ? (p.allow ?? []).map((a) => a.path) : []);
}

/** Imported fonts and printer profiles are never written back. */
const IMPORTS = ["**/*.[tT][tT][fF]", "**/*.[oO][tT][fF]", "**/*.[iI][cC][cC]", "**/*.[iI][cC][mM]"];
const MASKS = ["**/*-mask.[pP][dD][fF]", "**/*-mask.[pP][sS][dD]"];
/** The .label/.master paths the app reads, and so also writes, renames and removes. */
const documentReads = () => scopedPaths("fs:allow-read-file").filter((p) => !IMPORTS.includes(p) && !MASKS.includes(p));

describe("desktop master-file access", () => {
  it("can re-read .master files from disk", () => {
    expect(scopedPaths("fs:allow-read-file")).toContain("**/*.[mM][aA][sS][tT][eE][rR]");
  });

  // #103: an unscoped fs:allow-write-file only permits paths the dialog plugin
  // added to the runtime scope, so Save to an OS-opened .label or a remembered
  // .master failed with "forbidden path". Write must cover what read covers.
  it("can write back to every .label/.master path it can read", () => {
    const read = documentReads();
    expect(read.length).toBeGreaterThan(0);
    expect(scopedPaths("fs:allow-write-file")).toEqual(expect.arrayContaining(read));
  });

  // A pair asks once. Its mask is checked before atomic replacement, while
  // only the native lease can authorize a staged sibling of the chosen art.
  it("can check and atomically replace only PDF/PSD mask siblings without granting every export path", () => {
    for (const id of ["fs:allow-read-file", "fs:allow-exists", "fs:allow-stat", "fs:allow-write-file", "fs:allow-rename"])
      expect(scopedPaths(id)).toEqual(expect.arrayContaining(MASKS));
    for (const id of ["fs:allow-open", "fs:allow-write", "fs:allow-remove"])
      expect(scopedPaths(id).filter(path => MASKS.includes(path))).toEqual([]);
  });

  it("keeps single-file exports including Illustrator scoped to the user's save dialog", () => {
    expect(caps.permissions).toContain("dialog:allow-save");
    expect(scopedPaths("fs:allow-write-file").sort()).toEqual([
      ...documentReads(), "**/*-mask.[pP][dD][fF]", "**/*-mask.[pP][sS][dD]",
    ].sort());
  });

  // #390: the atomic save writes a temp .label/.master beside the target,
  // renames it over the original and removes it on failure.
  it("keeps export temps out of global filesystem grants while allowing atomic document and mask replacement", () => {
    const read = documentReads();
    for (const id of ["fs:allow-open", "fs:allow-write", "fs:allow-rename", "fs:allow-remove"]) {
      expect(scopedPaths(id)).toEqual(id === "fs:allow-rename" ? [...read, ...MASKS] : read);
      expect(caps.permissions).not.toContain(id);
    }
  });

  // File → Open Recent checks a remembered .label still exists before
  // opening it, so a moved file gets a readable error.
  it("can check whether a readable .label/.master still exists", () => {
    expect(scopedPaths("fs:allow-exists")).toEqual(expect.arrayContaining(documentReads()));
  });

  // Recovery checks .label mtimes; Save Label and Save Master also compare
  // their bound files against the baseline before overwriting another edit.
  it("can read modification times for every readable .label/.master", () => {
    expect(scopedPaths("fs:allow-stat")).toEqual(expect.arrayContaining(documentReads()));
  });

  // #112: on unix `**` skips dot-directories unless this is false, so a
  // .label under ~/.something/ was forbidden for both read and write.
  it("matches .label/.master files inside hidden folders", () => {
    expect(tauriConf.plugins?.fs?.requireLiteralLeadingDot).toBe(false);
  });

  it("can read a picked font or printer profile, and never write, rename or remove one", () => {
    expect(scopedPaths("fs:allow-read-file")).toEqual(expect.arrayContaining(IMPORTS));
    for (const id of ["fs:allow-open", "fs:allow-write", "fs:allow-write-file", "fs:allow-rename", "fs:allow-remove", "fs:allow-exists", "fs:allow-stat"])
      expect(scopedPaths(id).filter((p) => IMPORTS.includes(p))).toEqual([]);
  });

  it("can open a native file dialog", () => {
    expect(caps.permissions).toContain("dialog:allow-open");
  });

  it("limits usage directory listings and link inspection to runtime dialog scope", () => {
    for (const permission of ["fs:allow-read-dir", "fs:allow-lstat"]) {
      expect(caps.permissions).toContain(permission);
      expect(scopedPaths(permission)).toEqual([]);
    }
  });

  // confirmOverwrite's alert (#682).
  it("can show a native alert", () => {
    expect(caps.permissions).toContain("dialog:allow-message");
  });

  it("allows revealing exports and opening only web URLs, not arbitrary paths or schemes", () => {
    const opener = caps.permissions.filter((p) => (typeof p === "string" ? p : p.identifier).startsWith("opener:"));
    expect(opener).toEqual([
      "opener:allow-reveal-item-in-dir",
      { identifier: "opener:allow-open-url", allow: [{ url: "https://*" }, { url: "http://*" }] },
    ]);
  });
});

// The overlay title bar (src/titlebar.ts) runs the web content under a
// transparent title bar, so the header drags the window itself: Tauri's drag
// script calls start_dragging on a press and internal_toggle_maximize on a
// double-click (macOS zooms). Both are named here although the second is also
// in core:default, so narrowing that cannot silently break zooming. Nothing
// wider (no window-wide set); set-title keeps Mission Control naming the
// document now that the title text is hidden. titleBarStyle and hiddenTitle
// are macOS-only keys that Windows and Linux ignore.
describe("desktop overlay title bar", () => {
  const ids = caps.permissions.map((p) => (typeof p === "string" ? p : p.identifier));

  it("can start a window drag and zoom on a double-click, and still title the window", () => {
    expect(ids).toEqual(expect.arrayContaining([
      "core:window:allow-start-dragging",
      "core:window:allow-internal-toggle-maximize",
      "core:window:allow-set-title",
    ]));
  });

  it("grants no window permission beyond the ones it names", () => {
    expect(ids.filter((id) => id.startsWith("core:window:")).sort()).toEqual([
      "core:window:allow-close",
      "core:window:allow-destroy",
      "core:window:allow-internal-toggle-maximize",
      "core:window:allow-set-theme",
      "core:window:allow-set-title",
      "core:window:allow-start-dragging",
    ]);
  });

  it("overlays the main window's title bar and hides its title text", () => {
    const main = tauriConf.app.windows.find((w) => w.label === "main");
    expect(main?.titleBarStyle).toBe("Overlay");
    expect(main?.hiddenTitle).toBe(true);
  });

  // macOS paints the glass behind a transparent window, which needs the
  // private API flag; before macOS 26 it falls back to sidebar vibrancy. The
  // theme is pinned on the window so the glass tints with the text
  // (src/titlebar.ts).
  it("puts Liquid Glass behind a transparent main window", () => {
    const main = tauriConf.app.windows.find((w) => w.label === "main");
    expect(tauriConf.app.macOSPrivateApi).toBe(true);
    expect(main?.transparent).toBe(true);
    expect(main?.windowEffects?.effects).toEqual(["liquidGlassRegular", "sidebar"]);
    expect(ids).toContain("core:window:allow-set-theme");
  });
});

// A null CSP let any injected markup load and run remote code. Everything the
// app loads is bundled ('self', blob: previews, data: inlined assets) and the
// updater downloads from Rust, so no directive names a remote host or eval.
// The one exception is 'wasm-unsafe-eval' in script-src (#597): the AI
// export compiles CanvasKit's bundled wasm (src/ai/expand.ts). It allows
// WebAssembly compilation only, never JavaScript eval or new Function.
describe("desktop content security policy", () => {
  const csp = tauriConf.app.security.csp ?? "";
  const directive = (name: string) =>
    csp.split(";").map((d) => d.trim().split(/\s+/)).find(([n]) => n === name)?.slice(1);

  it("is enforced, allows no eval and names no remote host", () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp.replace("'wasm-unsafe-eval'", "")).not.toMatch(/unsafe-eval|https?:\/\/(?!ipc\.localhost)|\*/);
  });

  it("lets scripts compile bundled wasm and nothing broader", () => {
    expect(directive("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(csp.match(/wasm-unsafe-eval/g)).toHaveLength(1);
  });
});
