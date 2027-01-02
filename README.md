# Captiva

You fill a master. Captiva writes one print PDF with artwork and an
overprinting **White Ink** spot layer, and an editable Photoshop file with a
**White Ink** spot channel. An optional two-file export writes art/mask
pairs instead (**blue = white ink**, **white = knockout**).

Installers for macOS, Windows and Linux are on
[GitHub Releases](https://github.com/energee/art-files/releases).
Captiva also runs in a browser at <https://energ.ee/art-files/app/>, updated
with each release.

Open **Help → Captiva Guide** in the app or read the
[operator guide](https://energ.ee/art-files/guide/docs/) online.
The guide ships alongside the web app and update feed on GitHub Pages.
To read the [source](docs-site/content/docs) locally with Fumadocs:

```bash
npm ci --prefix docs-site        # always ci: a drifted install can fail the build
npm run dev --prefix docs-site   # http://localhost:3000
```

## Develop

Node.js 24 (`.nvmrc`, so `nvm use` picks it). The desktop window also needs a
stable Rust toolchain (`rustup toolchain install stable`), plus
`xcode-select --install` on macOS or the WebKitGTK dev packages on Linux.

```bash
npm ci
npm run dev            # browser editor
npm run desktop:dev    # Captiva native window (needs a stable Rust toolchain)
npm test               # vitest
npx tsc --noEmit
npm run lint           # eslint: react-hooks rules, zero warnings
npx knip@6.38.0        # dead code (CI runs it after the tests)
npm run build          # production bundle (vite build)
```

PDF regression tests require Poppler and Ghostscript (`brew install poppler
ghostscript` on macOS). CI installs both before running the suite.

`npm run strokecap` opens the dev-only stroke magnifier, `tools/strokecap.html`,
through the Vite dev server (the page needs it; opening the file directly fails).

The browser editor is always at http://localhost:5173. If something else holds
that port, Vite stops instead of moving, because the desktop window only looks
at 5173. Run a second browser-only copy with `npx vite --port 5174`.

`npm run desktop:build` writes the platform installer under
`src-tauri/target/release/bundle/`: a `.app` and DMG on macOS, an NSIS
`setup.exe` on Windows, an AppImage on Linux (Debian 13 "trixie" and newer).
Local Mac builds are ad-hoc signed. The release workflow signs and notarizes
for macOS and signs the Windows installer once its signing secrets are set
(see `.github/workflows/release.yml`); until then published Mac builds are
ad-hoc signed and Windows builds unsigned. Release process (version lockstep,
changelog, updater keys, GitHub Release) is `.agents/release-steward.md`.

## Check a release candidate

Use disposable copies, an isolated profile and the [operator acceptance checklist](docs/release-acceptance.md).
Do not run the publishing workflow to test a candidate.

- `node scripts/upgrade-compatibility.mjs` exercises tagged `.master` and `.label` writers/readers in both directions. It requires local release tags and uses the installed dependencies. Review `report.json` for refusals and data loss on downgrade, not just the exit code.
- On macOS, `node scripts/soak.mjs start --hours 8` detaches a quiet native WebKit run. Leave this login active. System sleep and display-off time extend the wall-clock duration. Stop only that run with `node scripts/soak.mjs stop REPORT_DIRECTORY`.
- `node scripts/soak-report.mjs REPORT_DIRECTORY` summarizes a cycle run: usable time, verified output consistency, observed preview and export latencies, and attributed memory trends. Exit 2 means still running, 1 means unsuccessful or insufficient evidence, and 0 means the recorded run met the overnight criteria. A pass covers that prepared build, not later changes, native save dialogs or press output.

## Headless generate

```bash
npm run generate -- beer.master values.json ./out
npm run -s generate -- beer.master --inspect
npm run generate -- beer.master batch.csv --check
npm run generate -- beer.master batch.csv ./out --preset print
```

Full flags, export presets and CSV or JSON batches:
[Headless generate](docs-site/content/docs/(reference)/generate.mdx). The legacy
texture/mask/config argv, kept for golden re-baselines, is in
[`docs/goldens.md`](docs/goldens.md).

## Check a printer handoff

Check **finished PDFs** against a separate job specification, not values copied
from the PDF. With Poppler and Ghostscript installed, use a new output folder:

```bash
npx tsx scripts/verify-print.ts --help  # intent JSON, units and example
npx tsx scripts/verify-print.ts --combined final.pdf --spec intent.json --out evidence
npx tsx scripts/verify-print.ts --art art.pdf --mask mask.pdf --spec pair.json --out pair-evidence
```

Review `report.json` and the rendered plates. Specify expected trim, bleed,
ink coverage and each code's exact value, orientation and region including
quiet zones. List **every permitted process ink**: an unlisted plate with
ink fails verification. Use zero minimum coverage for an optional ink.
`barcodes: []` requests no scan checks. A pass doesn't certify
press colour, stock, physical scans or printer acceptance.

## CMYK for the printer

Choose **CMYK** in the fill or stroke picker to specify exact ink percentages.
In **Settings → Output → PDF colors → CMYK**, use **Import profile…** to
convert RGB artwork (from its embedded profile, or as sRGB) with the
printer's CMYK ICC v2/v4 profile and embed it
as the output intent in print and art PDFs. The separate mask is not colour
managed. With no profile, CMYK conversion is unprofiled. **Original** (the
default) bypasses conversion. Both preserve the White Ink spot. These PDFs
do not claim PDF/X compliance.

With a printer profile selected, toggle **Proof colors** beside the view
controls to compare the original artwork with an on-screen print simulation.
The preview doesn't change the label or exports, or replace a press proof.

## Layout

Page, trim and bleed geometry live in `src/layout.ts`. Layer positions and
anchors live in each master. `src/planLayers.ts` plans one display list that
the PDF, canvas and PSD backends draw for both plates, keeping art and mask
registered. Static assets (fonts, the 2025 laurel) are bundled in `src/assets/`.

## Design docs

The [state-machine map](docs/state-machines.md) lists workflow owners, transition
guards and the tests to start with when changing editor or desktop behavior.

Specs and implementation plans live under `docs/superpowers/`. They are
engineering history, not the operator guide.
