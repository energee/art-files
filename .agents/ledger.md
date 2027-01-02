# Ledger

Findings and their status, across sessions. Append entries; newest at the bottom.

## Run state

Written by `playbooks/improve.md` at run start and read back by a resumed run. One
block, updated in place — not appended per run.

```
- base branch: <branch the entries below were worktree'd from>
```

## Entry format

```
## <date: ISO YYYY-MM-DD> <finding-slug>
- finding: [<principle>/<severity>] <file:line> — <what>
- status: open | in-progress | done | parked(<gap: context|capability|authority|proof|feedback>)
- attempts: <n>/3
- delta: <before → after evidence, e.g. "dup blocks 14 → 9; tests green">
- ruling: <parked entries only — which gap, what evidence, what would unpark it>
```

`file:line` records where the finding was **seen at audit time**, not where it lives when
someone works it. Earlier passes in the same run move code, so re-locate the finding
before fixing it: a citation that no longer resolves means the entry is a stale pointer,
never that the finding's scope is empty.

## Typed graph and provenance (optional)

Append any of these flat fields inside a finding entry. They are the canonical data
contract; existing untyped entries need no migration. Path, evidence, and learning
lines may repeat.

```
- id: <stable unique ID, using letters, digits, dot, underscore, or hyphen>
- depends-on: none | <ID>, <ID>
- read-path: none | <one repo-relative path; repeat field for more>
- write-path: none | <one repo-relative path; repeat field for more>
- acceptance: <one-sentence observable completion condition>
- observed-at: <commit where the finding was observed>
- attempted-in: <worktree path> @ <branch>
- evidence: <fresh command result or exact diff-review evidence>
- fixed-by: <commit containing the fix>
- verified-by: <verifier identity | same-context fallback> @ <commit verified>
- learning: none | <learnings.md entry or concise learning>
```

For an actionable finding to opt into graph scheduling it records `id`,
`depends-on`, at least one `read-path`, at least one `write-path`, and `acceptance`;
an omitted scheduling field means unknown, never empty, and requires serial fallback.
Use `none` as the sole path-field occurrence to state that a set is known empty; never
mix it with paths. IDs are case-sensitive, unique in the ledger, stable across status
changes, and match `[A-Za-z0-9][A-Za-z0-9._-]*`. Lowercase `none` is reserved for empty lists
and cannot be an ID. Dependency IDs remain comma-separated because their grammar excludes
commas. Each `read-path` and `write-path` contains one atomic path; repeat the field for
additional paths, so commas and spaces are preserved.

Readiness has four rules:

- An `open` or `in-progress` finding is ready only when every ID in `depends-on` is
  present and `done`. A missing ID, a parked dependency, or an open/in-progress
  dependency blocks it; missing IDs are invalid state rather than ordinary blockers.
- Dependency cycles and malformed present fields are invalid state. Stop before fix
  or merge work until `bash <ultraharness>/scripts/ledger-graph.sh <ledger>` reports `OK`.
- Only write/write overlap is a conflict. Reads are provenance and review scope:
  read/read and read/write overlap do not prevent a wave because worktrees isolate fix
  work and every candidate is updated and reverified before its serial merge.
- Write paths are lexical repository-relative paths. The analyzer removes leading
  `./`, repeated `/`, and trailing `/`; rejects absolute paths, `..`, backslashes, and
  wildcards; and treats equality or ancestor/descendant overlap as a conflict. Thus
  `config` conflicts with `config/app.yml`, while `config.yml` does not.

A finding with an `id` is typed history. Before it becomes `done`, it must carry at
least one `evidence` line, a hexadecimal `fixed-by` commit, and `verified-by` in
`<identity> @ <same commit>` form. Old done entries without an ID remain valid: their
absence of these later fields is compatibility history, not proof manufactured after
the fact.

Together the fields are the smallest provenance graph: `finding` names the governing
principle/lens and observation site; `observed-at` pins its time; `depends-on` records
causality; `attempted-in` records isolation; `fixed-by`, `evidence`, and `verified-by`
record implementation and evaluation; `delta` records measured change; `learning`
records what was revealed; and a parked status plus `ruling` records a named blocking
gap. Git history supplies the temporal sequence, so these relationships do not need a
separate event stream.

## Run stop format

Written by any playbook that stops a run early. This is a run record, not a finding:
no status, no attempts, no delta.

```
## <date: ISO YYYY-MM-DD> run-stopped
- stopped: <what stopped the run>
- unblocks: <what would clear it>
```

## Standing rules

- Never delete entries — mark them done or parked instead; the history is the point.
  A closed entry (done, or implemented/fixed on a branch that has merged) whose
  heading date is more than 30 days old moves verbatim to `ledger-archive.md`,
  unless it still lists an open or deferred follow-up or a live entry names its
  `id` in `depends-on`. Open, parked and in-progress entries stay here regardless
  of age.
- Parked requires a written ruling: which gap, what evidence, what would unpark it.
- One failed run never establishes "worker limitation" — retry before concluding
  anything about capability.

---

## 2026-08-25 canvas-preview-swap-phase3
- finding: [user request] canvas preview renderer Phase 3 — the swap, plus 3D-from-canvas pulled forward from Phase 4 (user decision)
- status: done
- attempts: 1/3
- delta: 2D preview renders per keystroke from planLabel+drawPlate (no worker, no debounce; asset assembly split off with asset-only deps); in-place editing = planLabel skip flag, v0.1.16 hide-and-rebuild plumbing deleted; 3D views texture via new drawPlates/sync buildLabelTextures (pdf.js retained only for the dev parity page); DELETED pdf/client.ts, pdf/worker.ts, tests/preview-client.test.ts, App's pdfs/needMask/inputs/built/buildChain machinery, TabsShell dispose; all six Phase-2 carried items landed; final review restored the dropped PREVIEW_RASTER_MAX_EDGE cap (backing store measured 5040px at bleed 0.2, now clamps at 4876). Verified in real Chrome (per-keystroke paint, same-frame edit skip, mask plate, eyes, 3D can from canvas plates, zoom ratchet, bleed repaint, zero worker traffic), parity 2.04-2.48% (max 5%), npm run generate builds all four exports; 260 tests + tsc green; v0.1.19. Commits e552d35..7e262a1 + docs.
- learning: replacing a rendering pipeline must port the old call's guard OPTIONS, not just its happy path — scaleCap's maxEdge half was silently dropped and only the final whole-branch review caught it
- Carried to Phase 4: PSD-on-plan (priority), drag-to-move, dynamic fonts via src/fonts.ts; deferred minors — half-painted plate if drawPlate ever throws mid-walk (unreachable today; offscreen+blit if it matters), shared buildError channel cleared by any successful frame (split per-source state before Phase 4 adds writers), mask plate repaints at split 0 (gate on split>0 if keystroke latency regresses at max zoom), planFrom() helper to dedupe the two planLabel spellings, unit pin on drawPlates scale math (needs DOM stub), barcode-halo test's translate-index scoping invariant, CanView 3D texture failures warn-only (spec amended to record this).

## 2026-09-04 master-as-layers-session-resume
- finding: [user request] Claude session 0bff2b49-40ae-4dac-b567-b62a13afff54 stopped at its session limit during v3 App/backend integration
- status: parked(proof)
- attempts: 1/3
- delta: unfinished App/backend contracts integrated; unified Layers list, rich multiline editors, variant-targeted edits, binding validation, Settings, PDF/PSD/canvas shared placement, legacy CLI conversion and four-format generation completed; version 0.1.43 prepared
- evidence: 765/765 tests across 60 suites, production build (including TypeScript), Cargo check, diff check and 0.1.43 release metadata gate pass; CLI generated all four exports with and without art; App DOM test exercises selection, content edit and undo
- ruling: remaining visual acceptance requires live browser access and Photoshop-rendered old/new PSD rasters; CUA returned no browser available, and ag-psd does not render editable text/vector/effects composites. PDF 600-DPI diff review is complete in tests/goldens/README.md. No release published.
- notes: horizontal/above/baseline binding and variant draw order remain deferred per approved spec; relative below bindings and chains implemented
- re-check 2026-10-11 @ 0bb506c: in-progress → parked(proof). The integration shipped and has been released through 0.1.106; the only remaining item is the Photoshop raster certification, still recorded as pending in tests/goldens/README.md (lines 22-30, 59). Unparks when someone renders the old/new PSDs in Photoshop at 600 DPI and commits the pair.

## 2026-09-05 release-build-performance
- finding: [user request] optimize builds after Windows release 33962816055 took 6m 2s, including 3m 22s in Cargo despite a cache hit
- status: done
- delta: release Rust pinned to 1.98.1 (the compiler in that successful run); superseded PR test runs cancel while main/release jobs remain protected; release jobs emit and upload per-target Cargo timing HTML for 14 days
- experiment: macOS arm64, rustc 1.97.1, existing 0.1.51 source/dist; initial dependency warm-up excluded (274 seconds). Alternating two default release app rebuilds and two with --config profile.release.package.label-lab.opt-level=1, touching src-tauri/src/main.rs before each; cargo build --manifest-path src-tauri/Cargo.toml --release --timings. Default: 71.55/81.96 seconds, 11262192 bytes. Candidate: 103.35/99.34 seconds, 13784848 bytes. Candidate averages 32% slower and is 22% larger; rejected, no profile change retained. Local results are not a Windows speedup claim; no startup comparison needed after rejection.
- evidence: four measured release builds pass; Actionlint 1.7.12 validates both workflows (shellcheck unavailable); YAML parsing, diff check and 0.1.51 release gate pass. No workflow dispatched or release published. Existing sidebar edits preserved.
- deferred: shared frontend build adds artifact transfer/dependency overhead for a small wall-clock saving; revisit if new timings show frontend dominating

## 2026-09-05 native-desktop-files
- finding: [Fail fast/high] src/masters.ts:40, src/App.tsx:1114,1441,1720 — custom masters cannot resolve on desktop; masterHint reads are uncontained; export prompts twice; the platform save is spelled three times
- status: done
- attempts: 1/3
- id: native-desktop-files
- depends-on: none
- read-path: src/files.ts
- read-path: src/masters.ts
- read-path: src/App.tsx
- read-path: src-tauri/src/main.rs
- read-path: src-tauri/capabilities/default.json
- write-path: src/files.ts
- write-path: src/masters.ts
- write-path: src/App.tsx
- write-path: src/model/fields.ts
- write-path: src/model
- write-path: src-tauri/src/main.rs
- write-path: src-tauri/capabilities/default.json
- write-path: tests
- acceptance: a .label whose masterHint escapes both roots opens to a named error plus a picker with no fs read; Export PDFs asks once and writes both plates or nothing; Open Master remembers a real path on desktop
- observed-at: 35bac01
- evidence: re-checked 2026-10-11 on 802d645. masterHint reads go through hintTrusted (src/masters.ts:254, added 739a778 #249); an untrusted hint is never read and missingMasterChoice names it "which was not read" with Locate/Use current (ace61a5 #376). Open Master uses the native dialog and keeps target.path (openMasterPicker, 74ec29c #59). Platform save is one saveThrough in src/files.ts (2325374 #359). Export pairs ask once on desktop, mask written beside the art file (802d645 #505)
- delta: all four parts closed. "Both plates or nothing" was superseded: a cancelled or failed second file reports the partial save by design (2026-09-27 issue-queue-export-and-cleanup, #359), not rolled back
- fixed-by: 802d645
- verified-by: same-context fallback @ 802d645

## 2026-09-05 masters-library-list
- finding: [KISS/med] src/masters.ts:20 — localStorage index is a single point of failure; a Rust list_masters over the library folder retires it and drives New Label from Master
- status: open
- attempts: 0/3
- id: masters-library-list
- depends-on: native-desktop-files
- read-path: src/masters.ts
- write-path: src/masters.ts
- write-path: src-tauri/src/main.rs
- acceptance: a .master copied into the library folder appears in New Label from Master with no registration step
- re-check 2026-10-11 @ 0bb506c: still open. src/masters.ts is still the localStorage row index (one key per master since #408); no list_masters command in src-tauri/src. #507 only memoised libraryEntries() reads

## 2026-09-05 updater-failure-tests
- finding: [tests/med] src/components/DesktopUpdater.tsx:142-145,203-211 — check() and downloadAndInstall() rejections untested
- status: done
- attempts: 1/3
- id: updater-failure-tests
- depends-on: none
- read-path: src/components/DesktopUpdater.tsx
- write-path: tests
- acceptance: DOM tests assert the silent-log path and the "Could not install the update" reopen
- re-check 2026-10-11 @ 0bb506c: still open, half done. tests/updater-dom.test.tsx covers a rejected downloadAndInstall ("Could not install", Update failed, Try again; #359) and a rejected manual check(). The automatic-check silent path (DesktopUpdater.tsx:164 console.error, checkRequest 0) has no test: no updater test spies on console
- delta (2026-10-21, branch test/updater-failures): tests/updater-dom.test.tsx adds "logs a failed automatic check without opening the dialog or marking the status bar" (rejected check() at checkRequest 0 → console.error "Automatic update check failed: offline", no dialog, empty status bar; fails when the log is dropped or the dialog opens), and the #318 test now asserts the reopened dialog holds "Could not install the update: offline" after a rejected downloadAndInstall(). Tests only; no source bug found
- evidence: npx tsc --noEmit, npm run lint, npx vitest run --testTimeout=180000 and node scripts/check-release.mjs origin/main green on test/updater-failures
- release: non-binary-impacting (tests and agent memory); no release queued

## 2026-09-05 legacy-oracle-deletion
- finding: [YAGNI/med] tests/legacy/plan.ts:1 — 1,220-line pre-v3 layout oracle and 8 suites
- status: parked(context)
- attempts: 0/3
- ruling: still the pixel-parity check for plan.ts; unparks when master-as-layers (2026-09-04 spec) replaces plan.ts, at which point the parity suites snapshot to golden data and tests/legacy goes
- delta (2026-10-08, branch fix/435): knip hits under tests/legacy 3 → 0; tests/legacy 7 files → 5 (+README). Deleted check-margins.mts (manual re-solve script; live positions are the master's) and hittest.ts with its self-testing suite tests/hittest.test.ts (no src counterpart; live hit-testing is covered by hittest-layers.test.ts); un-exported SHIPPED and the knip cascade (LOGO_ASPECT, collabLeftFrame, collabCenterFrame, customBarcodeBox). elements.ts stays only because elements/custom-layers/tracking suites test it against itself (README says so). tsc, lint and the 14 tests/legacy-importing suites green

## 2026-09-05 eslint-react-hooks
- finding: [evidence/high] package.json — no ESLint; 12 eslint-disable comments unverified
- status: open
- attempts: 0/3
- id: eslint-react-hooks
- depends-on: none
- read-path: package.json
- write-path: package.json
- write-path: .github/workflows/ci.yml
- acceptance: `npm run lint` passes in CI with react-hooks and jsx-a11y enabled
- re-check 2026-10-11 @ 0bb506c: still open, half done. ESLint with react-hooks rules-of-hooks/exhaustive-deps runs in CI (`npm run lint`, ci.yml:27; added 0606d97 #252). jsx-a11y is not a dependency and not in eslint.config.js

## 2026-09-05 vision-items
- finding: [UX/low] five delight items, each under 30 minutes: Reveal in Finder after export; drop a .master onto the window to register it; Recent Masters submenu; greyed Export explains itself via one shared gate and a tooltip; non-destructive dismissable warning alert (top-ten #10)
- status: open
- attempts: 0/3
- depends-on: native-desktop-files
- re-check 2026-10-11 @ 0bb506c: still open. Partly met: the blocked-export reason is a button that selects the invalid layer and PDF exports say "(rendering…)" (c66934b #507); Open Recent covers .label only (45c726e #506), not masters. No reveal-in-Finder, no .master drop handling (TabsShell/FileDrop), no dismissable warning alert found

## 2026-09-07 cli-generate

- status: implemented in feat/cli-generate (PR #58)
- delta: `scripts/generate-lib.ts` (DOM-free argv/inspect/coerce/build, kept under scripts/ so it is not a desktop bundle input) with `scripts/generate.ts` as the fs wrapper; `.master` + values JSON (single job or batch, `--variant/--asset/--set/--format/--label`, `--inspect`), legacy argv retained; title/export-name rule and PAGE_ART_ID moved into src/model so app and CLI name exports identically
- review follow-ups: page art on a master without that role layer is an error; a batch is validated, read and built whole before the first write; job overrides are type-checked per field against the target layer; FormatSet and the values/label source are closed unions
- evidence: 1015 tests pass (41 in tests/generate.test.ts incl. --label, --set, exit 2, tint, new-form page art, legacy config + collab, half-write, mistyped override); tsc clean; goldens unchanged; 0.1.64 release metadata gate passes. No release published.
- open: no non-default font-family test — the catalog ships only Poppins; add one when a second family lands

## 2026-09-25 v1-model-deleted
- finding: [YAGNI/med] src/model/document.ts, resolve.ts, lolev.ts, masterfile.ts — dead v1 authoring model kept alive by six test suites (audit 2026-09-05 #6, #7, #10); re-applied from stale PR #65 (005ce9b) onto current main
- status: done
- attempts: 1/3
- delta: document.ts/resolve.ts/masterfile.ts (919 lines) and 4 suites (653 lines) deleted; getPath/setPath → private in edit.ts (their one caller, beside deletePath), configDiff → convert.ts, v1 fixture → tests/fixtures/lolevV1.ts; kept (unlike #65) the v1 parseMaster validation tests (merged into model-types.test.ts) and the v3 shipped-vocabulary tests (model-lolev), both still live; model/fields.ts, merge.ts, types.ts, labelfile.ts stay (live importers)
- fixed-by: chore/65-retire-dead

## 2026-09-25 parity-harness-retired
- finding: [YAGNI/med] parity.html, src/dev/parity.ts, src/pdf/render.ts, rasterWorker.ts, pdfjs-dist (audit 2026-09-05 lines 27, 146) — dev-only parity page and the golden-diff pdf.js fallback; re-applied from #65 (24e05b5, 709892b)
- status: done
- attempts: 1/3
- delta: parity page + pdf.js raster path deleted; pdfjs-dist removed from dependencies (package-lock -278 lines); golden-diff requires pdftoppm (ci.yml installs poppler-utils; a missing binary is the script's own "install poppler" error, no probe spawn); strokecap page kept; pnpm-lock.yaml still lists pdfjs-dist (left to the pnpm-lock hygiene work)
- fixed-by: chore/65-retire-dead
- note: the pnpm-lock.yaml clause above is stale; see 2026-10-08 issue-437-ledger-archive

## 2026-09-27 issue-queue-339
- finding: [correctness/high] #339 — neutral PDF vectors converted to four-colour black
- status: done
- attempts: 1/3
- delta: neutral art fills/strokes use DeviceGray; coloured vectors and raster assets retain their existing colour handling
- evidence: 1177 tests pass with NODE_OPTIONS=--no-experimental-webstorage (Node 26 otherwise shadows happy-dom localStorage); TypeScript, zero-warning lint and release gate pass; Ghostscript 10.08 preserves DeviceGray black and converts gold to coloured CMYK; both 600-DPI art golden diffs have zero changed pixels
- release: binary-impacting; queued under Unreleased, no release published

## 2026-09-27 issue-queue-document-safety
- finding: [correctness/high] #263–#273, #287, #288, #290, #299, #304, #311, #341 — save races, malformed input and inconsistent model/CLI handling
- status: done
- attempts: 1/3
- delta: snapshot-aware saves; stable cancelled/failed save targets; decode errors surfaced; preflight before document replacement; editable label-only layers; complete master review; variant-order round trips; bounded archive inflation; optional CLI clears and dormant values; useful WebP error; independent nudges; precise barcode resize; unique variant names; actual QR default; shared plain-object test and native cloning
- evidence: 1195 tests pass; TypeScript, zero-warning lint and release metadata checks pass; focused DOM regressions retain the prior document and save target after each malformed open
- release: binary-impacting; queued under Unreleased, no release published

## 2026-09-27 issue-queue-ui-and-docs
- finding: #274–#276, #278–#281, #285–#286, #291–#293, #296–#298, #300–#303, #310, #312–#336, #342–#347, #350–#356 — keyboard/input correctness, updater safety, stale docs and redundant helpers
- status: done
- attempts: 1/3
- delta: restored cancelled text state; paragraph-aware justification; keyboard guide/can/swatch controls; stable scrub modifiers; selected-layer removal; platform hints; updater dirty gates and retry; readable rebind/Save As/drop errors; one plain-line field; shared PSD spacing decision; native file FIFO and CLI entry detection; Rust CI and declared Node/runtime dependencies; operator docs match current behavior; route suffix guards; recovered historical plan; corrected agent evidence
- evidence: 1209 tests across 106 suites pass (four workers to avoid machine-contention timeouts); TypeScript, zero-warning lint and release gate pass; all 10 Rust tests pass; docs production build passes; valid markdown/image endpoints return 200 and invalid suffixes 404
- release: binary-impacting; notes queued under Unreleased; version unchanged; no release published

## 2026-09-27 issue-queue-export-and-cleanup
- finding: #245, #254, #284, #289, #294–#295, #305–#309, #340, #348–#349 — export consistency, barcode backing, missing font coverage, semantic colour and redundant runtime code
- status: implemented; review branch fix/issue-queue
- attempts: 1/3
- delta: shared file routing and paired-export cancellation/partial outcomes; Windows/Linux Help updater; font-coverage errors before export; continuous barcode backing through the shared plan; independent full barcode tables and 600-DPI dots-QR/UPC decode tests; semantic colour port with ruler-click tests; native keyboard divider; legacy oracle moved under tests; unused sidebar/font/model/container code removed
- evidence: 1210 tests across 110 suites pass; TypeScript, zero-warning lint, production app build and release checks against main and stack parent pass. Windows download/edit race and renamed export destinations are covered. All three real labels' UPCs decode after the backing fix. Background-only experiment preserved every symbol pixel and rescued both textured cases. Four PDF golden raster diffs are empty; real Blue Agate changes stay inside the barcode backing.
- browser: local light/dark smoke, keyboard divider, narrow sidebar toggle; collapsed controls are inert. No baseline for visual-regression certification; Photoshop raster certification remains pending.
- remaining: #283 requires the printed Lupula phone scan before QR design changes. #244, #282, #338 already have green PRs #337, #358, #357. Full 95-issue disposition: docs/audits/2026-09-27-issue-queue.md.
- release: binary-impacting; notes queued under Unreleased, version remains 0.1.98. No merge or release performed.

## 2026-09-28 barcode-stroke-only
- finding: the barcode quiet-zone plate paints a solid rectangle the stroke halo already covers between the bars and around the digits
- status: done
- attempts: 1/3
- delta: the plate is a barcode switch, Solid background, off unless turned on. Preview, PDF and PSD paint the stroke halo either way, and the plate when the switch is on. The layer box still reserves the quiet zone.
- evidence: 600 DPI collab diffs are 0 px on bare stock (plate matched the page). Over a dark field the rectangle is gone and the white follows the bars and digit groups. Branch fix/barcode-stroke-only.
- release: binary-impacting; queued under Unreleased; version unchanged; no release published.

## 2026-09-28 barcode-mask-matches-stroke
- finding: the barcode mask strokes em-box pills around digit groups, so white ink hangs past the glyph halo (22% extra ink at 144 DPI on UPC 850051366040, 8.5 pt below the digits; the art ink was entirely inside the mask)
- status: done
- attempts: 1/3
- delta: preview, PDF and PSD mask plates paint the same bars and digit glyphs as the art stroke, in plate colours
- evidence: 1278 tests pass; tsc and eslint clean; release check against origin/fix/barcode-stroke-only passes. At 144 DPI, UPC 850051366040 and the rotated template go from 9220 / 6945 extra mask pixels to 0 either way. Shipped mask PDF flood diffs are 0 px at 600 DPI because the flood is the same blue. Art PDF and art PSD hashes unchanged.
- release: binary-impacting; queued under Unreleased; version unchanged; no release published.

## 2026-09-28 label-follows-replaced-master
- finding: [fail-fast/high] src/masters.ts — a label whose masterId no longer matches the file at its path (Save Master As over the same path) resolved the old IndexedDB bytes instead of the file
- status: done
- attempts: 1/3
- delta: label open follows the file and rebinds; a by-id library lookup returns null, drops that cache entry, and removes the stale index row. The Master menu's Remove drops a chosen library row and its remembered bytes; the file stays. tests/masters.test.ts and tests/masterpicker-dom.test.tsx cover both.
- release: binary-impacting; queued under Unreleased on fix/label-follows-master-file; version unchanged; no release published.


## 2026-10-05 ux-narrow-inspector
- finding: [UX/high] src/App.tsx:2326 — Narrow windows lose the preview when the inspector opens
- status: done
- attempts: 1/3
- observed-at: 1b0024900e92d56e90b3f212865e15ecb99fd260
- evidence: Chrome browser reproduction and DOM/accessibility measurements; full steps and source trace in docs/audits/2026-10-05-ux-narrow-inspector.md
- delta: investigation complete; runtime unchanged, fix remains open
- release: non-binary-impacting documentation and agent memory only; no release queued
- evidence: git diff --cached --check and node scripts/check-release.mjs origin/main passed on audit/ux-narrow-inspector documentation diff based on 1b00249; no application suite run
- re-check 2026-10-11 @ 0bb506c: still open. src/App.tsx:2276 still adds mr-[300px] whenever a layer is inspected and SheetContent stays fixed at w-[300px] (:2470); no narrow-window policy added
- delta (2026-10-21, branch fix/inspector-close-button): the fix is the close button. LayerInspector's header row gains a visible ✕ (aria-label "Close inspector", a SheetClose rendering a focusable Button) whose close-press clears the selection, as a bare Escape does, and returns focus on a keyboard close like Escape (review round: it first called clearSelection directly, which dropped focus to <body>); the Sheet stays non-modal and outside presses still keep a multi-selection. tests/inspector-escape-dom.test.tsx adds the close-button, keyboard focus-return and outside-press cases (red before the button, and before the SheetClose, existed). The narrow-window layout (375 × 812, 768 × 900) is closed as browser-only: the desktop window's minWidth is 1024 (src-tauri/tauri.conf.json), so the installed app never reaches those widths; no narrow-window panel policy was added
- evidence: npx tsc --noEmit, npm run lint, npx vitest run --testTimeout=180000 and node scripts/check-release.mjs origin/main green on fix/inspector-close-button

## 2026-10-05 ux-color-labels
- finding: [a11y/high] src/components/ColorField.tsx:164 — Fill and stroke hex fields have no accessible names
- status: done
- attempts: 1/3
- observed-at: 1b0024900e92d56e90b3f212865e15ecb99fd260
- evidence: Chrome browser reproduction and DOM/accessibility measurements; full steps and source trace in docs/audits/2026-10-05-ux-color-labels.md
- delta: investigation complete; runtime unchanged, fix remains open
- release: non-binary-impacting documentation and agent memory only; no release queued
- evidence: git diff --cached --check and node scripts/check-release.mjs origin/main passed on audit/ux-color-labels documentation diff based on 1b00249; no application suite run
- re-check 2026-10-11 @ 0bb506c: still open. ColorField's hex Input (ColorField.tsx:160) has an id but no aria-label, and LayerInspectorSections.tsx:351/386 label the groups with an h2 Heading, not a <label htmlFor>
- re-check 2026-10-26 @ eac33714bbfbc7df704fb4959d32ab7a0793cb1b: confirmed in real Chrome inspector; unnamed fill/stroke textboxes and two generic Pick color buttons remain. AUD-05 in docs/audits/2026-10-26-audit-results.md; retained accessibility observation under 2026-10-26-evidence/ui/. Existing finding remains open, not duplicated.
- follow-up 2026-10-27 @ eac33714 + uncommitted audit fixes: #546 corrected in the existing finding, not duplicated. Required ColorField context names Fill color / Stroke color and contextual picker/no-ink actions; inspector and direct component test callers migrated. Real Chrome ABV inspector exposes both distinct input and picker names; actual screen-reader speech remains unverified. Full suite 1668/1668, tsc/lint/build/knip pass; binary-impacting, Unreleased note queued.

## 2026-10-05 ux-decimal-input
- finding: [UX/low] src/components/TextEditor.tsx:731 — ABV decimals conflict with native input validation and stepping
- status: done
- attempts: 0/3
- observed-at: 1b0024900e92d56e90b3f212865e15ecb99fd260
- evidence: Chrome browser reproduction and DOM/accessibility measurements; full steps and source trace in docs/audits/2026-10-05-ux-decimal-input.md
- delta: investigation complete; runtime unchanged, fix remains open
- release: non-binary-impacting documentation and agent memory only; no release queued
- evidence: git diff --cached --check and node scripts/check-release.mjs origin/main passed on audit/ux-decimal-input documentation diff based on 1b00249; no application suite run
- re-check 2026-10-11 @ 0bb506c: still open. TextEditor.tsx:731 still renders type="number" with no step; #509 tightened validateField to plain decimals but the native step grid is unchanged
- fix 2026-10-13 on fix/ux-canvas-field-validation: PlainLineField's number box sets step="any" (UX audit #17); tests/text-editor-dom.test.ts asserts it

## 2026-10-08 issue-419-webstorage
- finding: [maint/med] #419 — Node 26 reportedly needs NODE_OPTIONS=--no-experimental-webstorage for `npm test` (2026-09-27 issue-queue-339 evidence)
- status: done
- attempts: 1/3
- delta: no flag added. Vitest 5 (#362) adds `localStorage`/`sessionStorage` to populateGlobal's override keys (Vitest 2 skipped keys Node already defined), so happy-dom's Storage replaces Node's native global, so the 2026-09-27 note is stale; tests/webstorage-dom.test.ts now fails if the native global ever wins again
- evidence: on fix/419 based on 361a4f9, full suite 114 files / 1290 tests pass on Node 26.8.2 with NODE_OPTIONS unset; new test passes on Node 24.19.0 and 26.8.2; tsc and zero-warning lint pass
- release: non-binary-impacting (tests and agent memory only); no release queued

## 2026-10-08 issue-410-lazy-dialogs
- finding: [perf/med] #410 — Settings, the Save Master review and the ⌘K palette (with cmdk) shipped in the entry chunk
- status: done
- attempts: 1/3
- delta: the three surfaces load on first open (PR #468). Entry chunk 892.6 kB → 764.1 kB at first measure; eager JS total about -60 kB. Review fixes: while a dialog's chunk loads, a hidden dialog-content placeholder (LazyDialog.tsx) keeps dialogOpen() true so keys stay off the tab (#244); a blocked first ⌘K no longer fetches the palette; a failed load names the way out (reload), and one DialogLoadFailed replaces two copies
- evidence: on fix/410, npx tsc --noEmit and npm run lint (zero warnings) clean; 20 related vitest files / 105 tests pass (app-v3-dom hit a 5 s timeout once under parallel load, then 27/27 passed alone); new tests/commandmenu-loading-dom.test.tsx fails on the pre-fix CommandMenu
- release: binary-impacting; CHANGELOG [Unreleased] / Changed bullet present

## 2026-10-08 issue-438-strokecap-tools
- finding: [maint/low] #438 — dev-only strokecap.html sat in the repo root beside index.html
- status: done
- attempts: 1/3
- delta: page moved to tools/strokecap.html (PR #482); npm run strokecap opens /tools/strokecap.html; README Develop names it; tests/dev-pages.test.ts guards the script path and the page's module script. Review fixes: test resolves paths from __dirname, regex accepts --open with or without the leading slash
- evidence: on fix/438 based on b40a2c2, npx vitest run tests/dev-pages.test.ts passes (2 tests); npx tsc --noEmit and npm run lint (zero warnings) clean; node scripts/check-release.mjs origin/main passes
- release: non-binary-impacting in effect (dev page, tests, docs); package.json script change counts as a build input, so the CHANGELOG [Unreleased] / Changed bullet is present

## 2026-10-08 issue-437-ledger-archive
- finding: [KISS/low] #437 — .agents/ledger.md had grown to 595 lines, mostly entries closed more than a month ago, and the parity-harness-retired delta still pointed at "pnpm-lock hygiene work" that is finished
- status: done
- attempts: 1/3
- delta: 41 closed entries dated before 2026-09-08 moved verbatim to .agents/ledger-archive.md (canvas-preview-swap-phase3, release-build-performance and cli-generate kept: they still list deferred or open follow-ups); ledger 595 → 345 lines; archiving rule added under Standing rules. Correction to parity-harness-retired: pnpm-lock.yaml was deleted from the repo in 41c10f2 (#247) and is gitignored since 67bb1c7 (#449), so nothing still lists pdfjs-dist and no pnpm-lock work remains
- evidence: on fix/437 based on 860b4be, every line of the old ledger appears in ledger.md or ledger-archive.md (sorted comm diff empty); no tests or scripts read the ledger
- release: non-binary-impacting (agent memory only); no release queued

## 2026-10-08 issue-423-node-pin
- finding: [maint/med] #423 — ci.yml ran Node 24 while release.yml and release-metadata.yml ran lts/*, so a new LTS could build a release on a Node major CI never tested
- status: done
- attempts: 1/3
- delta: `.nvmrc` (24) is the one pin; every setup-node step uses `node-version-file: .nvmrc` (PR #474). tests/node-version-pin.test.ts fails if a workflow names its own node-version or `.nvmrc` falls below engines `>=24.2.0`. Left as-is: the two publish-update-feed jobs only run `node -p` to read package.json's version on the runner's Node; `.nvmrc` pins the major, not the patch
- evidence: on fix/423, npx vitest run tests/node-version-pin.test.ts (6 passed), npx tsc --noEmit and npm run lint (zero warnings) clean, node scripts/check-release.mjs origin/main passed
- release: non-binary-impacting (CI config, tests, docs and agent memory); no release queued

## 2026-10-09 issue-433-module-split
- finding: [maint/low] #433 — six modules over 750 lines (production-readiness audit, 2026-10-08)
- status: in-progress
- attempts: 1/3
- delta: PR #490 splits three of them with no behavior change: model/edit.ts 1247 → 43 (editRecords, editLayers, editGestures, editVariants, editLabel, editSave), LayerInspector.tsx 1045 → 160 (Controls, Sections, Template), PreviewCompare.tsx 977 → 744 (previewOverlay.ts, InPlaceRichField.tsx). edit.ts's runtime export list is unchanged. tests/module-size.test.ts holds each split module and its parts at or under 750 lines. Still open: src/three/canScene.ts (848), src/psd/build.ts (811), src/components/TextEditor.tsx (780)
- evidence: on fix/433, npx tsc --noEmit and npm run lint clean, npm run build OK, related vitest files green (see PR #490)
- re-check 2026-10-11 @ 0bb506c: still in-progress. PR #490 merged as 94cb40b. Remaining three still over 750: src/three/canScene.ts 848, src/psd/build.ts 802 (811 → 802 after b37a27d #501), src/components/TextEditor.tsx 780
- release: binary-impacting (app source moved, no visible change); CHANGELOG [Unreleased] / Changed bullet present

## 2026-10-11 updater-download-timeout
- finding: [correctness/med] src/components/DesktopUpdater.tsx — update downloads had a 120 s whole-transfer timeout, so links slower than ~0.8 Mbps never finished
- status: done
- delta: one DOWNLOAD_TIMEOUT_MS = 15 min for download and downloadAndInstall; check() keeps 15 s; both updater DOM suites assert 900_000
- evidence: merged as 5c671b5 (#499)

## 2026-10-11 errmsg-everywhere
- finding: [consistency/low] AppMenu, DesktopUpdater, CanView, PreviewCompare, CharacterHeight, LazyDialog, TabsShell, MasterPicker, psd/worker — String(err) put a stray "Error:" prefix on user-visible messages
- status: done
- delta: every site outside App routes through errMsg; tests/errmsg.test.ts added
- evidence: merged as 53a3050 (#498)

## 2026-10-11 history-keyed-fold
- finding: [correctness/med] src/history.ts — an unkeyed edit within 500 ms of a keyed field session folded into that field's undo step
- status: done
- delta: an unkeyed edit after a keyed session opens its own step; plain scrub coalescing unchanged; tests/history.test.ts mounts useHistory
- evidence: merged as 1065c10 (#500)

## 2026-10-11 inactive-row-ink
- finding: [a11y/med] #440 src/components/LayerList.tsx — opacity-50 on inactive rows stacked onto the variant badge (2.15:1 light, 2.90:1 dark)
- status: done
- delta: inactive rows use text-muted-foreground (5.70:1 / 7.09:1 on the sidebar, 4.66:1 / 6.83:1 on the accent); hover/active accent ink overridden while inactive
- evidence: merged as ada3af5 (#497)

## 2026-10-11 export-error-scope
- finding: [correctness/med] #473 src/useExport.ts — a successful export cleared the shared buildError slot, wiping unrelated asset, master and menu errors
- status: done
- delta: success clears only the export's own last message (lastExportError ref); tests/use-export-dom.test.tsx is the hook's first coverage
- evidence: merged as 9af2082 (#504)

## 2026-10-11 desktop-quit-open-paths
- finding: [correctness/med] src-tauri/src/terminate.rs, main.rs — a hung webview cancelled every Dock quit forever; relative or dotted argv paths opened duplicate tabs
- status: done
- delta: a second terminate within 5 s quits (pure terminate_reply, unit-tested); opened paths canonicalised with dunce; non-macOS quit comment and workspace docs corrected (Windows logout skips the unsaved prompt)
- evidence: merged as dcf911f (#502)

## 2026-10-11 renderer-shared-plate-rules
- finding: [DRY/low] src/pdf/build.ts, canvas/draw.ts, psd/build.ts — pageDrawsOn, barcode digit start x and plate ink choice spelled per renderer
- status: done
- delta: pageDrawsOn exported once from planLayers.ts; digitStartX in plan.ts; local ink() helpers; L.WHITE_HEX replaces hardcoded #FFFFFF; PSD item loop exhaustive; no output change (goldens untouched)
- evidence: merged as b37a27d (#501)

## 2026-10-11 ci-hardening
- finding: [evidence/med] .github/workflows — no vite build or cargo fmt in CI; the macOS-only rust job never compiled the non-macOS cfg code; docs-site unbuilt in CI
- status: done
- delta: npm cache, npm run build, cargo fmt --check, rust-cross job (ubuntu + windows cargo check), docs.yml, persist-credentials false on release legs; cargo fmt applied; rust-version 1.77.2 → 1.90; tests/setup.ts sets IS_REACT_ACT_ENVIRONMENT once (54 copies removed)
- evidence: merged as 99e8964 (#503)

## 2026-10-11 export-pair-one-dialog
- finding: [UX/med] src/useExport.ts — Export PDFs/PSDs opened two native save dialogs on desktop
- status: done
- delta: the mask is written beside the chosen art file as <stem>-mask.<ext>; an existing file there falls back to its own dialog (nativePathExists); capability globs add *-mask.pdf/psd write and exists. Closes the last part of native-desktop-files
- evidence: merged as 802d645 (#505)

## 2026-10-11 app-ux-commands
- finding: [UX/med] src/App.tsx — no zoom or layer commands, blocked-export reason not actionable, libraryEntries() scanned localStorage on every render
- status: done
- delta: View → Zoom In/Out/Fit (⌘= ⌘- ⌘0) on every menu surface; palette Add/Remove Layer and a gated Delete key; blocked note is a button that selects the invalid layer (red dot in Layers, polite status); PDF exports read "(rendering…)"; a no-bench master switch commits directly; library read memoised on a refresh tick; raster images hide the Metallic toggle
- evidence: merged as c66934b (#507)

## 2026-10-11 zoom-command-leftovers
- finding: [UX/low] src/App.tsx:529 — 3D zoom steps from the rounded camZoomPct, so rapid presses can drift about 1%; Zoom In/Out menu items stay enabled at the clamp limits
- status: open
- attempts: 0/3
- observed-at: 0bb506c
- evidence: review leftover from #507 (c66934b)

## 2026-10-11 open-recent
- finding: [UX/med] desktop had no File → Open Recent for .label files
- status: done
- delta: src/recent.ts keeps the last ten paths in localStorage; TabsShell records on open and Save As; native submenu with Clear Menu; a missing file shows the open error and drops off; fs:allow-exists added on the .label/.master globs
- evidence: merged as 45c726e (#506)

## 2026-10-11 open-recent-menu-symbols
- finding: [UX/low] src/components/AppMenu.tsx:495 — set_menu_symbols is not re-applied after the Open Recent submenu rebuilds, so rebuilt rows can lose their SF Symbols
- status: wontfix — moot: menu icons removed (feat/menu-no-icons, 2026-11-13)
- attempts: 0/3
- observed-at: 0bb506c
- evidence: review leftover from #506 (45c726e)

## 2026-10-11 print-preflight
- finding: [print/med] src/pdf/build.ts, src/textheight.ts, scripts/generate-lib.ts — PDFs declared no TrimBox/BleedBox, unprintable characters surfaced only at export, and the CLI had no dry run
- status: done
- delta: TrimBox (die inset by bleed) and BleedBox on both plates, Producer "Label Lab <version>"; inspector warns on missing glyphs; `generate --check` runs pass 1 for every job and writes nothing. 600-DPI golden diffs 0 px on all four plates; PSDs byte-identical
- evidence: merged as 3701179 (#508)

## 2026-10-11 print-preflight-leftovers
- finding: [correctness/low] src/textheight.ts, scripts/generate-lib.ts:122-147 — U+FFFF is the one codepoint where fontkit and pdf-lib disagree on a missing glyph; `generate --check` reads a lone positional after the master path as the values file
- status: open
- attempts: 0/3
- observed-at: 0bb506c
- evidence: review leftovers from #508 (3701179)

## 2026-10-11 label-file-validation
- finding: [fail-fast/high] src/model/layers.ts, files.ts, fields.ts — colours, numbers and UPCs in .label/.master files were only shape-checked (#fff printed blue in the PDF, gold printed black, 1e1 passed as a number, spaced UPCs encoded garbage)
- status: done
- delta: fill/stroke must be 3- or 6-digit hex or none (3-digit widened on read), plates white|metallic, numbers plain decimals, UPC spaces/hyphens stripped and the check-digit message names the expected digit; bad dormant values dropped instead of refusing the label
- evidence: merged as 6f3f799 (#509)

## 2026-10-11 number-message-clarity
- finding: [UX/low] src/model/fields.ts:27 — "Expected a number." does not explain why inputs like `1e1` or `0x10` are refused
- status: open
- attempts: 0/3
- observed-at: 0bb506c
- evidence: review leftover from #509 (6f3f799)

## 2026-10-11 issue-511-asset-assembly-clears-errors
- finding: [correctness/med] #511 src/App.tsx:1056 — the asset assembly effect calls setBuildError("") on success, clearing unrelated header errors (export failure, refused master); the same shared-slot bug #504 fixed for exports
- status: open
- attempts: 0/3
- observed-at: 0bb506c

## 2026-10-11 release-0.1.106
- finding: [release] cut 0.1.106 from [Unreleased] after the 2026-10-11 merges
- status: done
- delta: version set in package.json, package-lock.json, Cargo.toml, Cargo.lock and tauri.conf.json; check-release against origin/main and label-lab-v0.1.105 passed
- evidence: merged as 0bb506c (#510)

## 2026-10-13 ux-menu-naming
- finding: [UX/med] UX audit items 6, 7, 8, 19, 20, 21 — Project vs Label and Save Master vs Save to Master… naming; ⌘K palette and View menu name commands differently; layer commands in no menu; Appearance only in Settings; Layers sidebar toggle in no menu or palette; New tab tooltip shows ⌘N on every platform
- status: in-review
- delta: Open/Save/Save As Label…, LABEL_DESC "Label"; Save Master… (live: reads Save Variant… on a variant, shared with the picker button); palette grouped from APP_MENUS with leading checks and old wording as keywords; Layer menu; View → Layers (controlled SidebarProvider, ⌘B display-only, no native accelerator); View → Appearance submenu backed by a shared useTheme store; platform-correct New tab title
- observed-at: 892a272
- evidence: branch fix/ux-menu-naming; tsc, lint, knip clean; full vitest at load ~64 gave only 5s timeouts, those files rerun with --testTimeout=120000

## 2026-10-22 sidebar-ux
- finding: [UX/high] src/components/LayerList.tsx, MasterPicker.tsx — sidebar audit: selected row ~1.05:1 on the sidebar (same as hover); power lit while OFF; 16px row switches; struck variant badge; permanent Save/Rename/Delete under the picker; Changed chip and multi-select hint each on their own line; canvas selection never scrolled the row into view; Rename/Remove only behind a hover "…"; grab cursor over names
- status: in-review
- delta: plan docs/plans/sidebar-ux.md; selected = sidebar-primary/15 (no edge bar, no name focus ring); PowerOff/Lock shown as exceptions, Power/LockOpen on hover; size-6 controls; no strikethrough; Rename/Delete Variant as picker sentinels, Save only while masterDirty; Changed in the group label; hint folded into the row title; scrollIntoView nearest; follow-up: "…" menu replaced by Pencil/Trash2 buttons on the selected row only + Base UI ContextMenu (Rename/Remove at the pointer) on every row (Rename / Lock|Unlock / Remove); lock button only while locked (click unlocks), so hover shows power only; power ink = on (off PowerOff muted even on hover, on/selected Power full ink, selected-row opacity-40 branch removed); lock title says click to unlock and focus moves to power after unlocking
- evidence: branch feat/sidebar-ux; layerlist + masterpicker DOM tests 78/78 after review fixes (/code-review xhigh: 16 findings, 11 fixed), tsc and lint clean; full vitest 1655 pass, 3 fail only from the worktree lacking node_modules/.bin/tsx (generate-cli, golden-diff); browser-checked dark and light on localhost:5197

## 2026-10-26 risk-based-audit-plan
- finding: [user request] create an application audit plan from the recommended ten-area risk matrix
- status: done
- attempts: 1/3
- observed-at: d0d1ad513dc15b4a4065b3d41d5f0ba7c00abc11
- delta: docs/audits/2026-10-26-audit-plan.md defines 41 scenarios across work preservation, print output, UPC/QR, document handling, desktop integration, editing consistency, accessibility, CLI, performance and engineering health; includes execution waves, acceptance authorities, fixture/environment manifests, evidence requirements and explicit physical/native proof gaps
- evidence: planning document validated against the working tree based on d0d1ad5: 41 unique sequential scenario IDs across ten areas, 14 resolving local links, three shell blocks passing bash -n and every referenced npm run script present in its package.json. Audit commands and application tests were not executed; no application pass is claimed.
- evidence: release handoff check `node scripts/check-release.mjs origin/main` failed because this checkout is version 0.1.107 while origin/main is 0.1.108. No release metadata was changed for this documentation-only task; the version mismatch remains outside this plan's scope.
- release: non-binary-impacting (audit plan and agent memory only); no Unreleased entry, version bump or release operation

## 2026-10-26 application-audit-execution
- finding: [user request] execute the ten-area, 41-scenario risk-based application audit
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- delta: docs/audits/2026-10-26-audit-results.md accounts for all 41 scenarios, seven confirmed findings (including the existing color-label finding), runtime/browser/CLI/print evidence, baseline failures and explicit native/Photoshop/physical proof gaps; no application fix applied
- evidence: real browser save/reopen, delayed-save snapshot and failed/cancelled Save As, recovery reload/restore/discard, text undo/redo, export/edit snapshot, image routing, accessibility/layout and 215-layer resource probes; actual CLI mode/error matrix, 600-DPI QR controls and CMYK conversion; macOS source-matched package build/process launch; 183 retained artifacts indexed with hashes
- evidence: Node 24.19.0, macOS arm64; tsc/lint/build/knip/npm runtime audit/docs checks pass; Rust fmt/check and 13 tests pass on 1.99.0 (CI pin 1.98.1 unverified); cargo audit exits 0 with six warnings; npm test fails 32/1658 (11 timeouts, 21 assertion/type failures), not rerun. Report validation checks all 41 scenario rows exactly once and 57 resolving local links.
- evidence: execution-revision release metadata gate passes for 0.1.108; earlier planning-revision 0.1.107 mismatch is historical, not the current result. External source transition during preparation recorded in report; no audit edits to application source.
- ruling: completed investigation with outstanding defects/proof gaps, not a clean application/production-print certification. Native AX trust false; Windows/Linux runtime, signed updater install, Photoshop rendered parity, physical print/scans, screen-reader speech and agreed performance budgets remain unverified.
- release: non-binary-impacting (audit documents/evidence and agent memory only); no Unreleased entry, version bump, release publication or public-feed change

## 2026-10-26 audit-dots-qr-payload
- finding: [correctness/high] src/qr.ts:48-58, src/planLayers.ts:391-393 — ordinary name-derived default dots QR does not decode from the actual 600-DPI PDF in any rotation; square styling with the same payload/geometry decodes in all four rotations
- status: parked(authority)
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-01; payload https://lolev.beer/beer/audit-labradorite; retained source PDF, dots/square crops, crop coordinates and ZXing decoder observations in docs/audits/2026-10-26-evidence/print/
- acceptance: intended payload decodes from supported styled exports and representative physical stock; preserve the existing printed-Lupula approval gate before changing the approved artwork
- follow-up 2026-10-27 @ eac33714: independent retained-crop ZXing smoke reconfirms dots 0/4 vs square 4/4 exact payloads. No QR artwork changed. Styling/keyline topology is implicated by the matched control, not a payload encoding defect.
- ruling: printed-Lupula iOS Camera and stock Android approval/proof is absent; obtain that gate before altering approved geometry, polarity, backing, quiet zone or default style. Physical scans remain unverified.

## 2026-10-26 audit-cmyk-qr-decode
- finding: [correctness/high] tools/to-cmyk.sh:10-15 — documented Ghostscript conversion exits 0 but loses the previously available short-reference QR decode at all four rotations
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-02; RGB Labradorite reference decodes at rotation 270 degrees, converted copy nowhere; UPC survives. Original/converted PDFs and 600-DPI crops retained in docs/audits/2026-10-26-evidence/print/. No physical scan certificate claimed.
- acceptance: documented printer conversion preserves exact code payloads on matched digital/physical proofs; investigate styling/color and conversion together rather than assuming one flag is the cause
- correction 2026-10-27: #543 decode-loss claim disproved. Retained CMYK Page rot 90 vs RGB 0; original crop sampled text. Correct transformed crop x=156,y=156 at 600 DPI decodes the exact Labradorite URL in one rotation. tools/to-cmyk.sh now passes -dAutoRotatePages=/None; fresh conversion retains 585.12×369.12pt, rotation 0, and original-position crop x=156,y=2262 decodes at 270°. No QR design change; digital fragility remains #542. Historical artifacts untouched; audit report carries explicit erratum.

## 2026-10-26 audit-blank-disabled-barcode
- finding: [correctness/high] src/model/resolveLayers.ts:61-76,153-162,174-181 — stored empty barcode fails applyValue before the later blank/disabled guard, blocking CLI and live editor export even after the layer is disabled
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-03; values JSON barcode empty exits 1; actual browser blank Code reports export blocked, Enabled checked=false retains that error. Retained CLI and browser observations under docs/audits/2026-10-26-evidence/. This is a shared resolver defect, not CLI coercion alone.
- acceptance: blank/disabled stored barcode values follow the documented non-blocking rule while enabled invalid literals and expanded references still block export
- follow-up 2026-10-27 @ eac33714 + uncommitted audit fixes: applyValue validates only enabled, nonblank literal barcodes; shape validation and enabled invalid-code fallback remain. CLI blank fixture --check failed exit 1 before, passes after and generates both PDFs; disabled garbage override also passes. Chrome blank/off has no export block; enabled 12345 blocks, disabling clears the error. Deterministic tests cover whitespace, disabled values, variant/override enablement and invalid expanded refs. Full suite 1668/1668, tsc/lint/build/knip/release gate pass; binary-impacting Unreleased note, no version bump.

## 2026-10-26 audit-layer-focus-invisible
- finding: [a11y/high] src/components/LayerList.tsx:231-235 — unselected layer-name button has no visible keyboard focus indication
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-04; actual Style button focus-visible=true, aria-pressed=false, outline none, 0px ring/shadows and transparent row; screenshot and computed measurements retained. Enter and keyboard reorder work; activation failure is not alleged.
- acceptance: keyboard focus is identifiable before activation on selected/unselected names in both themes; resolve conflict with prior sidebar no-name-focus-ring design without silently changing it in this investigation
- follow-up 2026-10-27 @ eac33714 + uncommitted audit fixes: inherited keyboard-only sidebar ring restored; selected-row tint unchanged. docs/plans/sidebar-ux.md explicitly supersedes the earlier no-name-ring decision because focus and selection serve different purposes. Real Tab/Shift+Tab and Enter show unselected/selected focus; light ring rgb(37,99,235), dark rgb(96,165,250), 2px shadow. Both themes visually inspected. Removed obsolete class-only styling test rather than re-pinning it.

## 2026-10-26 audit-file-target-semantics
- finding: [a11y/med] src/components/FileDrop.tsx:74-83,95-99,121 — click-to-browse drop well is a focusable presentation/generic node; nested file input is only named file upload, without slot context
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-06; mounted Metallic mask root DOM and Chrome accessibility tree retained at docs/audits/2026-10-26-evidence/ui/file-target-aria.txt. Keyboard handlers exist; missing semantics/context is the finding.
- acceptance: empty/loaded texture, mask and custom-image selection actions expose meaningful contextual names and roles without nested interactive-control conflicts
- follow-up 2026-10-27 @ eac33714 + uncommitted audit fixes: passive drop target plus sibling Browse/Remove buttons, contextual file input name, retained drop routing. Chrome empty/loaded Texture, Metallic mask and custom Image expose Browse <slot>; Remove mask/texture focuses Undo and Undo returns to Browse; custom image removal returns to Browse with document-undo hint. DOM regressions cover slot names, sibling controls, drop routing and removal focus. Native chooser and screen-reader speech remain unverified.

## 2026-10-26 audit-default-suite-red
- finding: [evidence/high] package.json:16, tests/save-races-dom.test.tsx and seven other suites — default npm test exits 1, leaving no green full-suite evidence for the audited environment
- status: done
- attempts: 1/3
- observed-at: eac33714bbfbc7df704fb4959d32ab7a0793cb1b
- evidence: AUD-07; 150/158 files and 1626/1658 tests pass; 32 fail (11 timeouts, 21 assertion/type diagnostics). Full compressed log and classification retained in docs/audits/2026-10-26-evidence/baseline/. Functional audit work was concurrent; resource contention/cascading failures are hypotheses, not established causes.
- acceptance: diagnose the earliest failed transition/timeout under controlled resources and provide explicitly new evidence for any correction; do not infer 32 independent product defects or suppress checks to manufacture a pass
- follow-up 2026-10-27 @ eac33714 + uncommitted audit fixes: retained diagnostics inspected before experiment. Earliest completed failed suite included generate's 5.817s legacy export; save-races timeouts precede the missing-DOM cascade. Audited Vitest default concurrent ceiling was 9 on 10 CPUs (158 workers spawned is cumulative, not simultaneous). maxWorkers:4 preserves isolation and 5s timeout. Controlled 1-worker four-suite experiment passes 140/140; final default npm test passes 158 files / 1668 tests in 26.71s without concurrent build/print/browser work. Original resource contention/cascade causality remains a supported hypothesis, not a proven independent product bug. Happy-dom teardown AbortError diagnostics remain visible, not suppressed.
- correction 2026-10-27 @ eac33714 + branch fix/audit-2026-10-26: maxWorkers:4 dropped. With the default ceiling (--maxWorkers=9) at load average ~10 the full suite passes 158 files / 1668 tests in 19.3s (vs 32.1s capped), so the cap is not needed for green and the audit's red run is attributed to its own concurrent build/print/browser work. No config change ships for #548.
- integration evidence: an intermediate new-code run exposed missing ColorField labels in direct test callers and a config-test closing-delimiter error introduced during agent cleanup; both corrected before final green run. Final targeted six suites 156/156, tsc, lint, production build, knip and release metadata gate pass. Docs typecheck passes; docs build compiled/generated 48 pages but exited 1 on Next.js SecurityFatalError upgrade gate. No dependency upgrade or gate bypass attempted.

## 2026-10-27 native-macos-pass
- finding: [user request] run the audit's blocked native macOS scenarios (A4, A5, D3, D4, E1, E2, E3) now that AX trust is granted
- status: done
- attempts: 1/3
- observed-at: d320002f (branch fix/audit-2026-10-26), macOS 27.0.1 arm64, 0.1.108 built with identifier com.labellab.audit / productName "Label Lab Audit" so its IndexedDB, master index and cache never touch the installed app
- evidence: E1 pass — Apple-event open of a .label gives one tab; reopening via dotted and relative paths focuses it, no duplicate. E2 pass — Cmd+S rewrites the bound file without a dialog; paired Export PDFs asks once and writes art + -mask beside it; re-export: macOS Replace for the art, existing mask is not overwritten, a second dialog opens on dirty-edit-mask, Cancel leaves the mask untouched and the status note names what was saved and what was cancelled. A4 pass — Cmd+W, Cmd+Q, the window close button and an AppleScript quit (Dock's terminate:) each show Save/Discard/Cancel; Cancel keeps tab and app. A5 pass — kill -9 after >2 s dirty, relaunch offers "Recover unsaved work?"; Restore returns the dirty tab and Cmd+S writes back to the unchanged original without a dialog. D3 pass — "./x.master" hint beside the label resolves; master moved away opens from the library cache; unknown id shows the different-master dialog (Use / Locate / Cancel). D4 — a .label symlink to a valid label stored outside (.bin) never opened (cold or warm) while a regular copy opened; no read observed, but LaunchServices may resolve the link before the app sees it, so plugin-fs scope enforcement itself is still unproven. #546 names (Fill color / Stroke color) confirmed in the native build.
- observations (low): Settings… sits in Edit with no Cmd+, (macOS puts it in the app menu); quit reuses the "Close “<tab>”?" title; cancelling the different-master dialog leaves an empty Untitled tab (by design per TabsShell pending comment); a symlinked .label that doesn't resolve to a .label does nothing with no message.
- blocked: the macOS 27 out-of-process save panel ignores synthetic clicks and drops AX references after Go to Folder, so Save As to a typed destination was not driven (Return/Escape do reach it). Windows/Linux, signed updater, Photoshop, print and screen-reader proof unchanged.
- release: non-binary-impacting (ledger only)

## 2026-10-27 native-ux-551-554
- finding: [ux/low] the four native-macos-pass observations, filed as #551 (Settings… in Edit, no ⌘,), #552 (quit prompt titled "Close"), #553 (cancelled different-master open leaves an empty tab), #554 (non-.label OS open does nothing)
- status: done (PR open, unmerged)
- attempts: 1/3
- observed-at: branch fix/native-ux-551-554 on 9c9866f8
- delta: Settings… gets ⌘, and moves to the Mac application menu (MAC_MENUS drops it from Edit); the close prompt reads "Save changes to “…” before quitting?" during a window-close sweep; onOpenSettled reports `cancelled` (different-master Cancel or its Locate picker cancel) and the shell closes a pristine tab openRouted made for that open, never a reused one; macOS Opened no longer filters by extension in Rust, the shell rejects a non-.label canonical path with a strip error and never reads it (shared isLabelName also serves the drop handler).
- evidence: new assertions red on main's src (appmenu, close-review-sweep, missing-master, tabs-os-open), green after; npm test 158 files / 1672 tests, tsc, lint, knip, cargo test 13/13, check-release pass. Not driven in the native app: real menu bar placement, ⌘, through muda, and the LaunchServices symlink path (D4 scope enforcement still unproven).
- release: binary-impacting; bullets under [Unreleased]

## 2026-10-27 signing-397
- finding: [security/medium] #397 — release builds are ad-hoc signed on macOS and unsigned on Windows
- status: done (PR open, unmerged; inert until credentials exist)
- attempts: 1/3
- observed-at: branch fix/397-signing on 9c9866f8
- delta: release.yml exports the six APPLE_* secrets to GITHUB_ENV only when APPLE_CERTIFICATE is set (all-or-none, fail-fast); tauri then signs with the Developer ID and notarizes. Windows: AZURE_TRUSTED_SIGNING_ENDPOINT/_ACCOUNT/_PROFILE repo vars make configure-updater.mjs add bundle.windows.signCommand (artifact-signing-cli 0.12.0, the renamed successor of the deprecated trusted-signing-cli, version-pinned because it runs beside the updater key; installed only when configured), AZURE_CLIENT_ID/SECRET/TENANT_ID secrets reach tauri-action.
- evidence: tests/configure-updater.test.ts (unset, all-set, half-set); Apple gate script run locally under /bin/bash 3.2 for none/partial/full; npm test 159 files / 1671 tests, tsc, lint, knip, check-release pass. Not verified: a real signed/notarized build (no credentials), YAML not linted (actionlint unavailable). Provider choice (Trusted Signing vs an OV/EV cert) is the user's.
- release: binary-impacting per check-release (packaged config input); [Unreleased] bullet queued

  ## 2026-10-27 qr-dots-decode-542

## 2026-10-27 updater-bold-notes
- finding: [correctness/med] src/components/DesktopUpdater.tsx — release-note headings and bullets were classified, but inline `**bold**` was displayed literally in the update dialog.
- status: done
- attempts: 1/3
- observed-at: 9c9866f8
- delta: render matched inline bold spans as React strong nodes after wrapped bullet continuation folding; plain text, unmatched markers and HTML-looking content remain text. No Markdown dependency or HTML interpretation added.
- evidence: mounted updater regression failed before (no strong nodes) and passes after; three updater suites / 15 tests, tsc and zero-warning lint pass. Isolated Chrome smoke mounted the real DesktopUpdater with mocked IPC only: three bold spans compute font-weight 700, literal HTML creates no img, unmatched marker preserved, visual screenshot inspected. No update downloaded or installed; temporary smoke entry removed.
- evidence: production build and release metadata check against origin/main pass for unchanged 0.1.109 with Unreleased notes; existing Vite large-chunk warning remains.
- release: binary-impacting; Fixed bullet queued under Unreleased, version unchanged. Prepared on fix/updater-bold-notes based on 9c9866f8; no release publication authorized.

## 2026-10-27 qr-dots-decode-542
- finding: [correctness/high] #542 (AUD-01) — the shipped keylined gold dots QR fails a digital decoder for most ordinary names
- status: fix in PR, HELD for the printed-Lupula iOS Camera + stock Android scan approval (design change)
- attempts: 1/3
- observed-at: branch fix/542-qr-decode on 9c9866f8
- evidence: 30-name corpus through the real route (planned QR → art PDF → pdftoppm 600 DPI → ZXing tryHarder, 4 turns). EC L (shipped): 6/30 names, 10/120 turns. Square style: 30/30, 120/120. Dots without keyline: 30/30, 120/120. EC M: 30/30, 108/120. EC Q: 30/30, 120/120. Keyline 10/8/5 px at L: 0/30 each, so the halo-size hypothesis was wrong. Cause: gold (luma ≈ 207) reads light inside the black keyline, so a dark module becomes a black ring around a light centre; more error correction recovers it, a thinner keyline does not.
- delta: shipped master qr ecLevel L → Q (style, colours, keyline, finders unchanged; 29 → 33 modules for typical names). DEFAULT_EC_LEVEL in qr.ts replaces three `?? "L"` copies. Corpus decode regression in tests/qr-print-decode.test.ts (red at L, green at Q). Goldens re-baselined per docs/goldens.md: 600 DPI diffs red only on the QR square (art 147,773 px in a 521 px bbox; mask 123,056 px in a 491 px bbox), PNGs committed.
- validation: npm test 158 files / 1669 tests, tsc, lint, knip, check-release pass. Not verified: any physical print or phone scan.
- release: binary-impacting; [Unreleased] bullet with a saved-master caveat

## 2026-10-27 text-fill-style-choices
- finding: [correctness/high] UX audit #1 — the inspector's Fill and Metallic did not change a text layer's drawn text (each stored line's copy of fill/plate won in planLayers drawableLines). [correctness/med] UX audit #2 — typing a new Style on the canvas learned every prefix as a master choice (the canvas opened the rich editor for choice fields; App's per-keystroke setContent learned each time).
- status: in-review (PR open, unmerged)
- attempts: 1/3
- observed-at: branch fix/text-fill-style-choices on e64285d7
- delta: drawableLines draws every line in `style.fill` and on `style.layer` unless the line's own layer is "white" (underlay); `_white_` runs unchanged. No file-format change (lines still store fill/layer). Choice layers open InPlacePlainField on the canvas; setContentIn takes `learn` (default true); in-place keystrokes pass false; PreviewCompare calls the new onEditCommit once when a non-cancelled session that edited ends, and App learns via new learnValueIn in the session's undo step. Same-pattern sweep: InPlacePlainField on an input+choices layer is covered by the same commit path. The QR Link box still learns per keystroke if a QR carries choices, but the inspector offers no QR vocabulary, so only a hand-edited .master can reach it; left as is. A metallic line inside a Metallic-off block now prints on white ink (the line toggle can only add an underlay).
- evidence: red before fix → green after: tests/plan-layers.test.ts (3 new), tests/model-choice.test.ts (2 new), tests/inplace-editor-dom.test.tsx (3 new), tests/app-v3-dom.test.tsx (1 new, red against main's App.tsx: 5 prefixes learned). `npx vitest run --testTimeout=180000 --hookTimeout=180000` 159 files / 1686 tests pass, collab/print goldens unchanged (byte-identical); `npx tsc --noEmit`, `npm run lint`, `npx knip@6.38.0` clean. Under machine load average 50–400, save-races-dom / close-save-master-dom (hard-coded 4 s waitFor) failed different tests per run, on main's src too. Not driven in the real app (no live Tauri/browser check).
- release: binary-impacting; two Fixed bullets under [Unreleased], version unchanged

## 2026-10-28 escape-keeps
- finding: [ux/med] src/components/InPlacePlainField.tsx:99, src/components/InPlaceRichField.tsx:143 — Escape in the canvas in-place text editors cancelled the session and undid the typing; user decision: Escape keeps the text and exits (Figma/Illustrator), same end as Enter/click-away
- status: in-review (PR open, unmerged; stacked on fix/text-fill-style-choices #564)
- attempts: 1/3
- observed-at: branch ux/escape-keeps on 91faf758
- delta: Escape calls the same onClose as Enter/click-away, so PreviewCompare's session-end effect fires onEditCommit once (choice learned once) and the session stays one undo step. Dead cancel path removed: onClose's `cancel` flag, PreviewCompare's onEditCancel prop, App's beforeTextEdit/editFlags baseline (and its reset in onProjectSaved). Other Escape-discards-the-draft editors left as is (out of scope): LayerList row rename, MasterPicker variant name, TextEditor choice picker draft, status-bar zoom % field.
- evidence: tests/inplace-editor-dom.test.tsx Escape tests red before (cancel path ran, editor stayed) → green after; tests/app-v3-dom.test.tsx Style session now asserts one ⌘Z reverts text + learned choice, #164 test uses ⌘Z instead of cancel, the two #278 cancel-dirty-state tests deleted with the path. `npx vitest run --maxWorkers=2 --testTimeout=180000 --hookTimeout=180000` 159 files / 1686 tests pass; tsc, lint, knip@6.38.0, build, check-release vs origin/fix/text-fill-style-choices pass. Not driven in the live app (DOM suites mount the real editors).
- release: binary-impacting; Changed bullet under [Unreleased], version unchanged

## 2026-10-27 ux-shell-trim
- finding: [ux/low] UX audit (ux-shell #10, #11, #13, #15; ux-master #1, #10) — UI that adds steps or noise: the picker's pink Save Master… lit for any label override (App.tsx masterDirty), a status-bar DPI control that only affects PSD/pixel ruler, a Settings → Appearance group duplicating View → Appearance, four single-plate export rows, and a resting drop hint that repeats the drag overlay
- status: in-review (PR open, unmerged)
- attempts: 1/3
- observed-at: e64285d7 (branch ux/shell-trim)
- delta: picker button gated on templateMoved (File → Save Master… still on masterDirty); status-bar DPI button deleted, Settings field renamed "PSD resolution"; Settings Appearance group and ThemeSwitch.tsx deleted; Export submenu/palette keep Export PDFs + Export PSDs only, useExport buildFull/exportPsd always build the pair (`which` parameter and null-plate handling removed); resting drop hint deleted (AssetDropOverlay already shows both zones mid-drag). Docs: masters-and-labels, variants, settings, export, workspace, preview, getting-started.
- release: binary-impacting; Changed/Removed bullets under [Unreleased], no version bump

## 2026-10-28 ux-dialog-trim
- finding: [ux/low] UX audit (ux-shell #2, #3, #4, #8, #9, #14; ux-master #3, #4) — dialogs and steps that decide nothing: the master-switch Continue card, a Save Master review with nothing to promote (and disabled pre-checked structural checkboxes), the close prompt's Save dropping master edits behind a Review Master… button, one quit dialog per unsaved tab, a greyed-out Restart Now with a "save first" note, Try again re-running a check, and a permanent "Up to date" status-bar chip
- status: in-review (PR open, unmerged; stacked on ux/shell-trim #563)
- attempts: 1/3
- observed-at: e16eb123 (branch ux/dialog-trim)
- delta: MasterPicker switches at once (offer/preview card, Open Master's applied:false staging and forced sidebar opening deleted); commitRebind's note reads "Switched to “X” · N value(s) benched: … · ⌘Z to restore". App requestMasterSave skips MasterSaveReview when masterChanges has no promote row and notes "Saved <file> — N changes"; review renders structural rows as text. TabsShell close-prompt Save runs masterSaveSlot then saveSlot (Review Master… and its warning deleted); one sweep (sweepUnsaved) serves window close/quit and DesktopUpdater's beforeRestart, with a one-time Review Changes… / Discard All / Cancel prompt for >1 unsaved tab. DesktopUpdater: `dirty` prop and amber note removed, Restart Now / Windows Install and Restart walk the sweep, Try again after a failed install re-runs install (update kept), "Up to date" no longer portaled to the status bar (reverses 2026-09-05 updater-current-status by user request).
- evidence: full suite 159 files / 1672 tests (--maxWorkers=2), tsc, lint, knip, build, check-release vs origin/ux/shell-trim pass. Browser check (vite :5271): Save Master review shows "Added to the master" as plain text and a checkbox only on the promote row. Not verified in a browser: the direct-save note (would open Chrome's native save picker), the quit/restart prompts (Tauri-only; covered by DOM tests with mocked IPC).
- caveat: ⌘Z after a master switch restores master and label but not art the switch put into an EMPTY texture/mask/image slot (asset slots are outside undo history); documented in commitRebind, docs and CHANGELOG. Filled label values count as promotable, so a filled label still opens the review.
- release: binary-impacting; Changed/Removed bullets under [Unreleased], no version bump

## 2026-10-27 inspector-trim
- finding: [ux/med] UX audit (layer editing) #5, #4, #6, #8, #9, #12 — LayerInspector.tsx:146-160 Enabled/Locked rows repeat the row's power and lock; LayerList.tsx:318 Pencil repeats the inspector name box; LayerInspector.tsx:181 "Content" heading sits over a caption that names it; Lock offered on page art (LayerInspector.tsx:156, LayerList.tsx:368) where hittestLayers skips it; Tint raster shown on SVG art (LayerInspectorSections.tsx:272); Metallic live with Fill "No ink" (LayerInspectorSections.tsx:367)
- status: in-review
- attempts: 1/3
- observed-at: e64285d7
- attempted-in: .agents/worktrees/inspector-trim @ ux/inspector-trim
- delta: inspector Enabled/Locked Field rows → two header icon buttons (Power/PowerOff, Lock/LockOpen; aria-pressed, names "Enabled"/"Locked"; badges beside them); no lock in the inspector, the row's lock icon or the row menu on background/mask; selected-row Pencil removed (inspector name box, double-click, right-click Rename remain); Content heading removed; Tint raster gated on the existing App `rasterArt` prop (now passed to ImageGeometry); MetallicToggle disabled (not hidden, matching its existing `disabled` prop) while fill is "none". Not done here: the inspector name box's commit model (audit #4 second half), Lengths in (#3).
- release: binary-impacting; [Unreleased] Changed + Removed bullets queued, no version bump

## 2026-10-28 units-scale
- finding: [ux/med] UX audit (layer editing) #3, #4 second half, #7; master audit #9 — App.tsx:662-663 two unit states (inspector mm|pt, rulers in|pt|px), neither persisted; LayerInspector.tsx "Lengths in" row on every layer; PreviewCompare.tsx:554 drag readout always inches; status-bar trim readout only opened a third unit picker; image Scale (LayerInspectorSections.tsx:265, planLayers.ts:238) drew w × scale while resize and Width wrote w/h; inspector name box committed per keystroke
- status: in-review
- attempts: 1/3
- observed-at: 2dad999e
- attempted-in: .agents/worktrees/units-scale @ ux/units-scale (stacked on ux/inspector-trim, #562)
- delta: one LengthUnit (in/mm/pt/px, rulers.ts) in App state, persisted in the existing `lolev-view` localStorage entry (read and write guarded); drives rulers, inspector length fields, drag/resize readout (lengthLabel) and margin inset; RulerUnitPicker gains Millimetres; View → Units submenu (four check rows, both menus and ⌘K) replaces the status-bar readout, which is deleted with sizeLabel and the inches() helper. Type size and letter spacing stay pt, stroke width stays px at 600 DPI (DESIGN_DPI, not the output-DPI px unit). Image `scale` removed from ImageLayer: parseMaster folds it into w/h for master layers and variant diffs (against the unfolded master), foldLabelScale folds label overrides on open (App openProject, generate-lib), converters fold v1/v2 collab scale. Known limit: a label override of size or scale over a master/variant scale ≠ 1 folds against the already-folded master. Inspector name box: draft, commit on Enter/blur (trimmed, non-empty, changed), Escape restores.
- evidence: tests/image-scale-fold.test.ts pins the pre-change planLayers boxes for a master+label with scale on master layers, a variant diff, a variant-added layer, label overrides and the laurel; collab-variant-goldens (byte digests) unchanged.
- release: binary-impacting; [Unreleased] Changed + Removed bullets queued, no version bump

## 2026-10-28 ux-export-memory
- finding: [ux/med] UX audit (ux-shell #1, #12; ux-master #2, #5) — every desktop re-export opened a save dialog in the OS's last folder plus Replace?, then a second dialog plus Replace? for the `-mask` file that always existed after the first export; PDF export waited for the preview (`pdfExportBlocked` required `previewReady`, a gate left from 83b64945, though buildFull reads no canvas asset); ⌘E on an invalid label did nothing
- status: in-review (PR open, unmerged; stacked on ux/shell-trim #563)
- attempts: 1/3
- observed-at: e16eb123 (branch ux/export-memory)
- delta: useExport remembers each tab's last PDF and PSD art path in memory and rewrites the pair there with no dialog; the first export's dialog opens on `<.label stem>.<ext>` beside the tab's .label (bare export name without one); the mask is always `<art stem>-mask.<ext>` beside the art file, never a dialog (nativePathExists and the `-mask` fs:allow-exists globs deleted); Export PDFs As… / Export PSDs As… (menu, palette, native menu; no shortcut, ⇧⌘E is Export PSDs) ask again, opening on the remembered file; resetDocument forgets the paths, and a change of the tab's .label path (Save Label As, a first save) drops them (review: Save As then ⌘E silently rewrote the previous beer's PDFs; tests/export-pair-dialog-dom.test.tsx red before, green after). PDF export gated like PSD; Command.note / titleOf deleted (the "(rendering…)" note was its only user). A disabled export-* key selects the first invalid layer (shared with the header note's click).
- release: binary-impacting; Changed bullets under [Unreleased], no version bump
- evidence: 12 new/changed assertions red on the parent's src (export-pair-dialog, app-ux-commands, tauri-capabilities), green after; full `npx vitest run --maxWorkers=2` 159 files / 1681 tests, tsc, lint, knip 6.38.0, npm run build, check-release vs origin/ux/shell-trim pass. Runtime-scope persistence read in tauri-plugin-dialog 2.8.3 `save` (fs_scope.allow_file, in memory). Not driven in the native app (real dialogs, silent rewrite).

## 2026-10-28 new-application-icon
- finding: user supplied replacement LabelLab.icns and label-lab-icon.svg.
- status: done
- attempts: 1/3
- attempted-in: repository root @ main (uncommitted working tree)
- delta: replaced src-tauri/app-icon.svg with the supplied vector, regenerated existing platform icon variants with Tauri CLI, and installed the supplied macOS ICNS unchanged. Existing favicon and touch-icon links consume the refreshed PNGs.
- evidence: npm run tauri -- icon src-tauri/app-icon.svg succeeded; generated icon.png visually inspected; npm run build passed and emitted updated favicon/touch PNGs; node scripts/check-release.mjs origin/main passed; cmp confirmed SVG and ICNS match supplied originals byte-for-byte. Installed desktop/Dock appearance not exercised.
- release: binary-impacting; Changed bullet queued under Unreleased, version unchanged. Cosmetic change alone does not warrant cutting a release.

## 2026-10-28 issue-569-white-ink-pdf
- finding: [user request] #569 — replace the default art/mask PDF pair with one print PDF carrying the printer's White Ink spot separation.
- status: implemented; human proof gates remain open
- attempts: 1/3
- attempted-in: .agents/worktrees/white-ink-pdf @ feat/white-ink-pdf (stacked on ux/export-memory, PR #566; base 12f85957)
- delta: combined PDF preserves the art content stream and adds a top White Ink OCG, DeviceCMYK-magenta alternate Separation, fill/stroke overprint, outlined white text/digits, and red-inverted uploaded-mask samples. Shared glyph geometry replaces the PSD-only walk without changing the legacy byte goldens. Export PDF / As are the default; persisted Settings reveals the unchanged legacy paired/individual PDF commands. CLI defaults to the print PDF; --two-file preserves the old pair. PSD output stays unchanged.
- evidence: new combined-builder tests failed before (buildPrintPdf absent). Real Lupula fixture exported 77 spot stroke paints with OP/op true; tools/to-cmyk.sh retained both flags and gs tiffsep emitted White Ink plus C/M/Y/K, without an extra preservation flag. Temporary proofs are under /tmp/label-white-ink-proof; smoke scripts removed.
- evidence: real Chrome editor at localhost:5286 — Settings toggle off/on, persisted after reload, optional export menu with no legacy accelerators, and default menu showing Export PDF with Cmd+E. Actual UI export wrote one 281652-byte PDF; uploading a three-tint PNG and pressing Cmd+E wrote one 281868-byte PDF, with no browser errors. Only the save-picker boundary was replaced to capture bytes; application builders and image decoding ran unchanged. Native menu visibility transitions are exercised by DOM tests with mocked Tauri IPC, not a live native menu bar.
- evidence: actual npm run generate with a packed master, values and uploaded mask wrote only cli-single/lupula.pdf; --two-file wrote cli-pair/lupula.pdf plus lupula-mask.pdf. pdfinfo reports title Lupula label, one 585.12 x 369.12pt page, rotation 0, Producer Label Lab 0.1.109.
- evidence: separation comparisons require exact solid interiors, allowing only one-pixel raster edges at 150 DPI. With collab alpha PNGs, GS changes 27 C/M/Y/K edge samples; opaque-PNG and image-free controls change zero. The rasterizer cause is unproven, not claimed as a geometry change. White separation matches the legacy mask away from AA edges; fractional page dimensions also allow the outermost page row/column. Live-versus-outlined text bounds match within 0.05pt at 1440 DPI; grid-fitted/vector edge neighborhoods allow two pixels while counter interiors remain exact.
- evidence: npx tsc --noEmit and npm run lint pass; migrated legacy save-race suite passes 28/28. Earlier full suite had 163/164 files passing; the remaining suite assumed the now-hidden export-both command and cascaded. Its legacy pair scenarios now explicitly enable the setting and no longer wait for the preview.
- evidence: final feat/white-ink-pdf verification after simplification — npx tsc --noEmit, zero-warning npm run lint, npm test (164 files / 1725 tests), npm run build, knip 6.38.0 and check-release against origin/ux/export-memory all pass. Existing happy-dom teardown AbortError diagnostics and Vite's large-chunk warning remain visible. Docs npm run build --prefix docs-site passes and generates 48 pages. No application source changes after these checks.
- ruling: not production-certified. Acrobat layer/Output Preview inspection and the printer's accepted proof remain human gates; issue #569 stays open. No PDF/X or ICC-profile claim.
- release: binary-impacting; Added bullet under Unreleased plus aligned export notes, version unchanged at 0.1.109. No merge or release authorized.

## 2026-10-28 issue-570-571-prerequisite-gates
- finding: [user request] work through the remaining GitHub enhancement queue in its recorded order.
- status: parked(context)
- attempts: 1/3
- attempted-in: .agents/worktrees/white-ink-pdf @ feat/white-ink-pdf
- evidence: #570 explicitly requires matched real-label studio/daylight photos, a side-by-side gap analysis and user-selected gaps before tuning. The existing can view rendered successfully in Chrome, but no .label fixtures or matched photographs were found in the checkout. No material, tone-map, geometry or lighting edits made.
- evidence: #571 task 0 requires Blue Label Digital's RGB-versus-CMYK acceptance, output condition/ICC, and named-ink requirements. The issue and existing audit explicitly record these as unavailable; repository searches found no .icc/.icm profiles or answers.
- ruling: unpark #570 when matching reference photos/labels are supplied, then obtain the specified gap selection; unpark #571 when the printer answers task 0. Do not invent a profile or claim generic Ghostscript conversion is printer-approved. Both issues remain open.
- release: no additional binary changes for these investigations.

## 2026-10-28 pr-573-simplify-review-proofs
- finding: [user request] run simplify and code-review on #573; attach actual PDFs for testing.
- status: done (review corrections and PDF packet; Acrobat/printer proof gates remain open)
- attempts: 1/3
- attempted-in: .agents/worktrees/white-ink-pdf @ feat/white-ink-pdf, starting at 817d132
- delta: simplified duplicate one-file PDF build/save/error handling into one lifecycle while retaining print destination memory and always-prompted legacy plates. Two independent reviewer slices identified five actionable findings; all corrected.
- finding: [correctness/high] pdf/whiteInk.ts — uploaded-mask alpha was discarded. Preserve the original inverted-red tint and attach a grayscale alpha SMask, rather than baking alpha into tint (which would erase earlier white ink). Regression failed before with 231,634 wrong solid pixels; corrected separation test passes over both prior white ink and bare stock.
- finding: [correctness/med] pdf/outline.ts — glyphsForString omitted substitutions that pdf-lib's text encoder performs. Use layout(text).glyphs with raw advances, matching the subset encoder. Actual Barlow Condensed office maps six characters to four glyphs; normal and rotated raster regressions now match production subset:true embedding. Suggested Devanagari repro was withdrawn because the existing fontkit runtime throws regeneratorRuntime before export; no dependency added.
- finding: [evidence/med] tests/print-pdf-separations.test.ts — any intermediate mask tint was treated as an AA edge, exempting entire partial-tint interiors. Only neighboring value transitions now identify edges, including 0/1 transitions; constant partial-tint interiors must match exactly.
- finding: [correctness/high] AppMenu.tsx — asynchronous native menu generations could install out of order and close the replacement. Serialize installations process-wide, including component lifetimes. Deferred-install regression failed before (two concurrent installs) and passes after.
- finding: [correctness/med] AppMenu.tsx — updater relabeling touched a closing generation during a menu rebuild. Require the installed generation to be live before accessing its item or reporting an asynchronous failure. Regression reported a closed-item error before and passes after.
- evidence: six targeted suites pass 36 tests, including the new alpha, actual-font ligature and deferred native-lifetime regressions. Both independent reviewers inspected the corrections and reported no remaining findings; they ran no checks. Native race proof uses the real React menu lifecycle with a modeled IPC/resource boundary, not a live AppKit menu bar.
- evidence: actual Chrome editor exports through the simplified lifecycle saved one 281652-byte print PDF, one 71255-byte art PDF and one 71370-byte mask PDF, with expected saved-file notices and no browser errors. Only the picker/write boundary captured bytes; real application builders ran.
- evidence: seven actual PDFs generated under tests/fixtures/print-pdf/: Lupula combined/art/mask/CMYK and type-transparency combined/art/mask. Sample beer data is explicitly marked not for production. All have one page; each combined file, including the CMYK conversion, retains White Ink OCG/separation and fill/stroke overprint. The transparency proof has an alpha soft mask. Lupula art and type mask rasters were visually inspected.
- evidence: actual proof PDFs passed Ghostscript tiffsep. Transparency proof process plates differ at 188 edge samples each, with zero interior differences; White Ink column densities measure 100.0%, 74.9%, 50.2%, 0.0%. Generic CMYK conversion is not printer-profile approval.
- evidence: default npm test completed 161/164 files but hit four unchanged 5-second deadlines in pdf-print-build (2), generate (1) and close-save-master (1). No assertion failure was reported. Full-suite scheduling experiment uses --maxWorkers=2; timeouts and repository configuration remain unchanged. Contention is a hypothesis, not a measured independent defect.
- delta: merged updated parent ux/export-memory e7eb126c into b9b808e1; resolved the additive ledger-only conflict by preserving the icon and White Ink histories. Published the source corrections and all seven proof PDFs; the primary GitHub raw download resolves to a real one-page PDF.
- evidence: final verification at b9b808e1 on feat/white-ink-pdf passes npx tsc --noEmit, zero-warning npm run lint, npm test -- --maxWorkers=2 (164 files / 1730 tests, unchanged timeouts), npm run build, knip 6.38.0, release metadata against parent e7eb126c, and docs production build (48 pages). Happy-dom AbortError teardown diagnostics, Vite chunk-size and docs metadataBase warnings remain visible. No application source changes after these checks.
- release: binary-impacting corrections covered by the updated Unreleased feature note; proof PDFs/tests are non-binary-impacting. Version unchanged at 0.1.109; no main-branch merge, release or printer certification.

## 2026-10-28 casual-ui-copy
- finding: user requested less em-dash-heavy UI copy and more casual descriptions.
- status: done
- attempts: 1/3
- attempted-in: repository root @ ux/casual-ui-copy (uncommitted working tree)
- delta: rewrote layer/override/ruler/zoom tooltips, master-save descriptions and notices, updater descriptions, and SVG/barcode/import warnings as shorter conversational sentences. Kept technical limits and consequences intact. Left comments, artwork content, missing-value dash, recent-file name separator, and internal PSD diagnostic unchanged.
- evidence: npm run build and node scripts/check-release.mjs origin/main passed. Browser smoke at localhost:5173 observed new layer power/zoom titles and opened ruler settings; screenshot confirmed the new margin description fits the popover. Desktop-only updater states and native save dialogs not visually exercised. Copy-only changes; no new tests or behavior changes.
- release: binary-impacting; Changed bullet queued under Unreleased, version unchanged.

## 2026-10-28 fixed-layer-control-columns
- finding: user selected mockup B: always-visible Show and Lock controls in fixed columns, with a separate selected-row Remove column.
- status: done
- attempts: 1/3
- attempted-in: repository root @ ux/casual-ui-copy (uncommitted working tree)
- delta: LayerList uses eye/eye-off and open/closed lock controls in stable labeled columns; locking works both ways without moving keyboard focus. Trash is separated and selected-row-only; background and mask leave the lock cell empty. Existing enabled, variant, removal and undo semantics retained. Updated Layers and Inspector guides; removed obsolete hover/layout/wording assertions and added lock-focus transition regression coverage.
- evidence: on ux/casual-ui-copy with these uncommitted changes, layerlist-dom passes 32 tests; npm run build (including TypeScript), npm run lint, and node scripts/check-release.mjs origin/main pass. Build retains its large-chunk advisory. Chromium smoke at localhost:5293 exercised unlock/relock, focus retention, hide/show, stable control coordinates, unchanged selection, removal and keyboard undo, and absent page-art locks; sidebar screenshot inspected at 1280x900. No PDF/export runtime change; export files not generated in this smoke.
- release: binary-impacting; Changed bullet queued under Unreleased, no version bump or release operation. This interface-only change does not require a standalone release.

## 2026-10-28 native-about-icon
- finding: user requested the replacement Label Lab icon in the About window.
- status: done
- attempts: 1/3
- attempted-in: repository root @ ux/casual-ui-copy (uncommitted working tree)
- delta: macApplicationMenu explicitly passes the bundled defaultWindowIcon into About metadata and owns its resource through menu teardown. Added the narrowly scoped core:app:allow-default-window-icon permission. Ordered the existing 256px PNG first in bundle.icon so the embedded icon is sharp and fills the native About image area instead of using the 32px thumbnail. Removed the incidental whole-menu-shape assertion that pinned About:null.
- evidence: final native debug app bundle build passes; 37 tests across five menu/capability suites, lint, and release metadata vs origin/main pass. Launched a separate rebuilt native app, waited for the custom application menu, opened About with macOS accessibility automation, and visually inspected /tmp/label-lab-about-final.png: the new Label Lab mark appears at normal size above the name/version. Native smoke caught and corrected a missing permission and low-resolution default icon before handoff. Closed only smoke processes; pre-existing running app left untouched.
- release: binary-impacting; expanded the existing Unreleased icon note, no version bump, publication or installed-app replacement. Existing running binaries require a rebuild/restart to receive the icon.

## 2026-10-28 compact-layer-controls
- finding: user screenshot feedback: control positions and the crowded Show/Lock/Remove headings look jarring.
- status: done
- attempts: 1/3
- attempted-in: repository root @ ux/casual-ui-copy (uncommitted working tree)
- delta: removed the headings and divider; compact right-aligned 24/24/32px columns retain an 8px gap before trash and stable positions. Explicit 24px targets replace size-6, which measured only 19.5px under the app's 13px root font. Tooltip descriptions and contextual accessible names retained. Updated Layers guide and existing Unreleased note.
- evidence: Chromium screenshot at 1280x900 inspected; actual pointer targets measured 24x24px, unchanged control coordinates across hide/show, lock/unlock and selection changes, and selected-row-only trash verified. Final npm run build (including TypeScript), npm run lint and node scripts/check-release.mjs origin/main pass on ux/casual-ui-copy with these uncommitted changes; existing build chunk-size advisory remains.
- evidence: PR isolation in .agents/worktrees/layer-controls-about @ ux/layer-controls-about, based on ux/casual-ui-copy (PR #574): 69 tests across six layer/menu/capability suites, npm run build, npm run lint, and release metadata vs origin/ux/casual-ui-copy pass. Unrelated copy work remains on the parent branch.
- release: binary-impacting; no version bump or publication. Presentation-only refinement; no standalone release recommended.

## 2026-10-28 pr-575-wording-assertions
- finding: user-reported CI job 122686763646 in run 40649740014 failed four assertions pinned to wording changed by parent PR #574.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/layer-controls-about @ ux/layer-controls-about
- delta: removed obsolete off-variant explanation, master-margin description and save-status wording assertions (including paired negative checks); retained variant activation, selection, margin lock/unlock and direct-save behavior coverage. Removed the purely wording-based canvas-lock tooltip test rather than pinning replacement copy. No runtime code changed.
- evidence: the linked CI log supplies failing-before evidence; did not rerun to confirm the reported failures. After npm ci --ignore-scripts supplied the isolated worktree's own dependencies, npm test passes 160 files / 1690 tests with Vitest 5.0.5. TypeScript, lint and release metadata vs origin/ux/casual-ui-copy also pass. An earlier run using ancestor dependencies lacked worktree-local CLI binaries and hit an art-test race; the clean-dependency full run passes both.
- release: this follow-up is test-only, non-binary-impacting; existing application Unreleased notes and version remain unchanged.

## 2026-10-28 pr-575-unused-menu-export
- finding: user-reported Knip failure: MAC_MENUS remained exported after its only external consumer, a wording/layout test, was removed.
- status: done
- delta: made MAC_MENUS module-private and removed its obsolete exported-for-tests comment; the native menu still uses the same table.
- evidence: in .agents/worktrees/layer-controls-about @ fix/575-menu-export, npx --yes knip@6.38.0 passes with no findings; 28 menu tests, TypeScript and release metadata vs origin/ux/casual-ui-copy pass. LSP references unavailable (no server); repository search found only the local declaration and native menu consumer.
- release: export-only cleanup, no user-visible behavior change; existing Unreleased notes suffice, version unchanged.
## 2026-10-28 pr-574-copy-test-failures
- finding: [tests/high] PR #574 CI run 40649476994 failed four DOM tests because they asserted the UI wording replaced by the PR.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/574-tests @ fix/574-tests, based on 2e62e8ec (PR branch ux/casual-ui-copy)
- delta: removed obsolete copy assertions and stale negative checks from inspector, ruler and save suites while retaining off-variant enablement, multi-selection and margin-lock behavior coverage. The direct Save Master test now unpacks the saved archive and checks the reordered layers instead of punctuation in the notice.
- evidence: npm test -- --maxWorkers=2 passes all 1696 tests across 160 files with unchanged timeout limits. Initial default-worker run passed the four repaired cases but hit 5000ms timeouts in unrelated text-edit and PSD-raster cases. npx tsc --noEmit, npm run lint, npm run build, npx --yes knip@6.38.0 and node scripts/check-release.mjs origin/main pass. Existing build chunk-size advisory and happy-dom fetch-abort diagnostics remain.
- release: repair is non-binary-impacting (tests and ledger only); PR's existing Unreleased UI-copy bullet remains sufficient. No version bump or release operation; no application behavior changed.

## 2026-10-28 pr-575-base-conflicts
- finding: user requested resolution of PR #575 conflicts with its updated ux/casual-ui-copy base.
- status: done
- delta: merged origin/ux/casual-ui-copy; preserved both additive ledger histories, retained the parent's stronger saved-master archive assertion, and kept obsolete wording checks removed from ruler and save tests. No application behavior changed.
- evidence: on fix/575-menu-export in .agents/worktrees/layer-controls-about, npm test -- --maxWorkers=2 passes 160 files / 1690 tests; npm run build (including TypeScript), lint, knip@6.38.0 and release metadata vs origin/ux/casual-ui-copy pass. Existing chunk-size advisory and happy-dom fetch-abort diagnostics remain.
- evidence: parent PR #574 merged as 86fd240f and its branch was deleted during integration. Retargeted #575 to main and merged origin/main, preserving the compact controls and About icon notes. Re-ran the full 1690-test suite (--maxWorkers=2), build, lint, Knip and release metadata against origin/main: all pass.
- release: conflict resolution adds only tests and ledger changes; existing Unreleased application notes remain sufficient, no version bump or release operation.

## 2026-10-28 pr-573-land-after-566
- finding: #566 squash-merged as 87959863, so #573 conflicted with main in 8 files; a separate review of #573 found no blockers and some inaccurate comments.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/white-ink-pdf @ feat/white-ink-pdf
- delta: merged #566's final head 771a3dd1 (tree identical to main 87959863; only a ledger conflict, both sides kept), then recorded origin/main with -s ours. Corrected the useExport comment that claimed the print PDF never overwrites the pair's art file (both default to `<label>.pdf`), the outline/PSD comments that called the neutral path structurally ag-psd's BezierPath, and the RenderSettings doc; the native menu now filters MAC_MENUS once for both rows and symbols. Restored tests/fixtures/print-pdf/lupula-art.pdf, which a Finder alias had replaced in the working tree.
- evidence: tsc, lint, 8 menu/export/PDF suites (94 tests) and check-release vs origin/main pass; diff vs main is the same 42 files as the PR's diff vs its old parent.
- release: binary-impacting; existing Unreleased bullets suffice, no version bump.

## 2026-10-28 ui-languages
- finding: user requested extracting app labels and adding languages in a new PR.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/ui-languages @ feat/ui-languages, stacked on ux/casual-ui-copy (#574)
- delta: added i18next/react-i18next, 579 English-source message keys in complete English/Spanish/French/German catalogs, a saved Settings language picker with system detection and English fallback, locale-aware dates, translated menus/palette/controls/a11y/dialogs/validation and native file-filter factories. Switching preserves workspace/editor instances and user content. Historical notices retain their creation language; new messages use the current language. Release notes, raw external errors, document content and numeric-entry syntax are unchanged. Removed obsolete wording/field-order tests and wording-only assertions; retained behavioral coverage.
- evidence: final npm run build passed; full Vitest suite 159 files / 1701 tests passed (--maxWorkers=2 --testTimeout=180000 --hookTimeout=180000); lint and knip@6.38.0 passed; npm audit --omit=dev --audit-level=high found 0 vulnerabilities; check-release against origin/ux/casual-ui-copy passed. Build reports the existing large-chunk warning; happy-dom emits fetch-abort teardown diagnostics without failing tests.
- evidence: browser smoke on isolated :5276 switched English/Spanish/French/German, visually checked settings and German inspector, preserved unsaved beer text named "Untitled" and the exact editor DOM node through switching, and reloaded into saved German with translated recovery controls. A throwaway tsx run verified all four menu models retain 41 unique native symbol titles. Catalog audit found no missing literal message keys or placeholder mismatches across locales. Native desktop menu rendering/update-install UI were not exercised in a packaged app.
- release: binary-impacting; Added bullet under Unreleased, version unchanged. Settings guide documents supported languages, unchanged content, and historical-notice behavior.


## 2026-10-28 pr-577-rebase-and-review
- finding: #577 conflicted with main after #574 (its own parent, squash-merged), #575, #566 and #573 landed. Review found a blocker: About/Hide always got `text`, so the Mac menu lost "Label Lab" in every language. Should-fix: the Node harness and tests followed the OS locale; alert tone read a translated "Note:" prefix; an English-only "Invalid master file" rewrite; behaviour tests deleted; doc comments dropped; dates lost the operator's region.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/rebase-577 (detached) → feat/ui-languages
- delta: rebased the language commit alone onto main. Kept #575's eye/lock/trash row and #573's export commands, settings toggle, menu install queue and visibleEntries; translated their strings in all four catalogs (Spanish "Export PDFs" is now "Exportar los PDF" so it no longer collides with "Export PDF" in symbol matching) and the language switch now rebuilds the native menu (labels dep). About/Hide keys name the app; Node resolves English; isNote() reads the prefix in every language; the override rewrite uses the translated prefix; restored settings-focus (now asserts the Language picker) and the Label filter assertion; restored ScrubField, choices, options, lock and validateBindings comments; shortDate uses the system's region of the UI language.
- evidence: see the commit's verification run below.
- release: binary-impacting; existing Added bullet under Unreleased, version unchanged.

## 2026-10-28 ui-portuguese
- finding: user asked to add Portuguese to the UI languages (#577).
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/ui-portuguese @ feat/ui-portuguese
- delta: added Brazilian Portuguese (`pt`, "Português") to the language list and a complete `pt` catalog in all eight locale files (618 keys, tsc-enforced parity with en) from a shared pt-BR glossary; pt-BR and pt-PT system tags both resolve to it. "Add layer" is "Nova camada" so the Layers header button stays on one line (measured: "Adicionar camada" needs ~118px of ~94px available). Settings guide and the Unreleased language bullet name Portuguese.
- evidence: tsc, full Vitest 165 files / 1734 tests, lint, knip@6.38.0 and check-release vs origin/main pass; new i18n assertions (pt-BR/pt-PT resolution, picker label, 1 camada / 2 camadas) failed before the change. Throwaway probe: pt native menu titles unique, every pt "Note:" message passes isNote; no key translated differently across catalogs. Browser smoke at 127.0.0.1:5288 in pt: menus, Layers list, view switcher and Settings render translated; layer header fits.
- note: French ("Ajouter un calque") and German ("Ebene hinzufügen") Add layer buttons still wrap to two lines in the Layers header (pre-existing from #577).
- release: binary-impacting; existing Unreleased Added bullet updated, version unchanged.
- delta 2: src-tauri/Info.plist declares CFBundleLocalizations (en es fr de pt) so AppKit-drawn UI (Open/Save panels, Dictation, Emoji & Symbols) follows the macOS language and the app is listed under per-app Language & Region. Native pieces follow macOS, not the in-app picker (would need AppleLanguages + relaunch; skipped). i18n test pins the plist list to `languages`.
- delta 3: i18n.ts drops its hand-rolled listener store; useLanguage re-renders through react-i18next's useTranslation (i18next emits languageChanged even when the resolved language is unchanged). Catalog merge is one Object.assign over a list. New i18n test proves a pt → system switch on a pt machine re-renders (failed with the hook removed). Full suite: 5 DOM timeouts under load, both files pass alone.
- delta 4: header messages are `{ text, note }` (useOwnedError.ts HeaderMessage); notes are marked where made, so `isNote` (prefix-matching "Note:" in every language) is gone. Texture/mask load errors use useOwnedError slots instead of an English "Could not load …" prefix match (never cleared in other languages). Two raw English errors ("Could not save master", "Could not open master") now go through t(). Removed the "languagechange"/"storage" listeners (desktop: one window, languages fixed at launch); the invalid-stored-preference test now re-imports i18n. New DOM test: an open's note stays amber after switching to German (fails with the flag dropped). tsc, lint, knip@6.38.0, full Vitest 165 files / 1735 tests pass.

## 2026-10-28 i18n-followups
- finding: user asked to fix six follow-ups after 0.1.110: non-English window title stuck on "Untitled", FR/DE Add layer wrapping, native-menu smoke test in a packaged build, stale `-mask.pdf` beside a print PDF, untested invalid-override path, flagged pt wording.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/i18n-followups @ fix/i18n-followups
- delta: TabsShell chains window set_title writes (two in flight at boot, "Untitled" then its translation, could land out of order; measured in a debug build launched with -AppleLanguages pt-BR: 0.1.110 code showed "Untitled", fixed build "Sem título" on two launches; a single in-app language switch already titled correctly, ruling out non-ASCII). Print PDF save checks for `<name>-mask.pdf` beside it (new nativeExists in files.ts, fs:allow-exists widened to `*-mask.pdf` only) and leaves a warning note; never deletes. maskBeside is the one mask-path rule. FR "Nouveau calque", DE "Neue Ebene" (measured at 1710px: old 111px/2 lines, new 104/82px/1 line). pt: benched → "reservado(s)", "Saved {{files}}." → "Salvamento concluído: {{files}}." ("Folha metálica" kept: it is only a ⌘K keyword). failed-open test gains a Spanish invalid-override case (fails when the prefix rewrite is removed).
- evidence: new tests tabs-window-title-dom (red before fix), export-pair stale-mask case (red before), failed-open Spanish override (red with rewrite removed). Smoke build (identifier com.labellab.smoketest, separate storage; the user's running 0.1.110 untouched) in pt-BR: app/File/Edit/Layer/View menus and Export/Appearance/Units submenus all Portuguese. tsc, lint, knip@6.38.0, check-release, full Vitest pass.
- note: the stale-mask warning is unit-tested only, not exercised through a real Save dialog. pt wording is a non-native best-effort pass.
- release: binary-impacting; Unreleased Fixed bullets added, version unchanged.
- delta 2 (code-review xhigh): stale-mask warning moved off the shared buildError slot onto the export's own note (exportNote is now a HeaderMessage), so it never overwrites another source's error, obeys exportFresh, and clears on edit; the check runs after the export lifecycle (warnIfStaleMask, guarded by an exportRun counter) and a failed check reaches UncaughtErrors. withSuffix is the one extension rule for export names. Window title writes skip outdated titles (no per-keystroke queue); fresh tabs start with the translated "Untitled" (tabs.ts takes it as a parameter, staying i18n-free). `npm run generate` warns on stderr about an older --two-file mask (GenerateIo gains exists). Dead bare "benched" keys removed from shell.ts (20 lines); pt save confirmations all use "salvamos". Tests: title tests now report after the first write is in flight (each fails with its fix removed), generator stale-mask tests (red before), export stale-mask test asserts another error survives and an edit clears it.
- not changed: print and pair still both default to `<label>.pdf` (finding: warn arrives after the overwrite). Changing the default print name is a product decision left to the user. A set_title IPC that never settles still blocks later titles (same as the suggested in-flight-flag design).

## 2026-11-03 inspector-density-phase-a
- finding: 2026-11-03 UX review item 9: src/App.tsx is 2,848 lines with 33 useState and 109 hook calls; plan docs/plans/inspector-density.md (Phase A = tasks 1–3).
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/inspector-density @ feat/inspector-density
- delta: three hooks moved out verbatim, no behavior change: src/useViewPrefs.ts (rulers/guides/unit/lightDeg + lolev-view storage), src/useZoomPan.ts (zoom, typed zoom, wheel, right-drag pan, 2D↔3D zoom handover; carried mode is now a boolean is2d, equivalent), src/useRenderSource.ts (debounced asset assembly, bitmap cache, assetsFailed). Task 3 deviated: texture/mask/customImages stay in App.tsx (history, saves and the unmount guard write them). App.tsx 2,848 → 2,606 lines.
- evidence: new tests view-prefs-dom, zoom-pan, render-source-dom each failed (module missing) before the move. tsc, lint, knip@6.38.0, build and check-release vs origin/main pass; full Vitest 185 files / 1,935 tests pass with --maxWorkers=4. At default parallelism 2 (main baseline) to 18 DOM tests time out under load; every one passes alone. Chromium smoke at localhost:5292: wheel 100→140%, typed 200%, right-drag pan, 200% carried into Can view and back, no console errors (headless Chrome needs --use-angle=swiftshader for the Can view's WebGL).
- release: binary-impacting (src/ only); "Internal cleanup, no visible change" bullet under Unreleased → Changed, version unchanged.

## 2026-11-04 release-readiness
- finding: user asked whether another release can be cut.
- status: done
- attempts: 1/3
- evidence: live main ec939b9faefef65b8cc608b8c1d23d1943fece46 has successful test, Rust, Linux/Windows cross-check and dependency-audit jobs in https://github.com/energee/art-files/actions/runs/41778585928. Latest published release is label-lab-v0.1.116 (2026-10-30), with all four platform artifact sets; latest release workflow succeeded.
- evidence: local main c2f2454a (one commit behind live main) passes `node scripts/check-release.mjs label-lab-v0.1.116`; metadata remains synchronized at 0.1.116 and binary changes have Unreleased notes. This is a queued-change check, not a passing release-mode check for a new version.
- ruling: recommend 0.1.117 after the combined print PDF passes Acrobat PDF/X-4 Preflight, including CMYK fills and White Ink. PR #665 and docs/plans/cmyk-export.md explicitly leave this check open: the monitor-class sRGB output intent and DeviceCMYK under an RGB intent may be rejected. No later certification found in the ledger or issue comments. Record the result; obtain the printer's CMYK output profile and correct the intent if rejected.
- notes: security/updater and transparent-image White Ink fixes warrant the release. Open camera-drift #673 is a preview defect, not identified as a print blocker; guide hosting #629, docs SEO #649 and Illustrator export #597 remain backlog. Open PRs #661/#594/#593/#592 are not required to finish this release.
- release: readiness investigation and ledger only, non-binary-impacting; no version bump, release PR, merge, workflow dispatch, tag or publication performed.

## 2026-11-04 pdfx-release-blocker
- finding: [correctness/high] #675 src/pdf/pdfx.ts:49-57 — combined PDFs declare PDF/X-4 but embed a monitor-class sRGB output intent; PDF/X permits printer-class output intents only.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/release-0.1.117 @ release/0.1.117, based on ec939b9f
- evidence: actual CLI Starter and Lolev exports succeeded. Decoding the Lolev PDF's OutputIntents/DestOutputProfile yields 736 bytes, class mntr, RGB colour space and acsp signature. A synthetic CMYK + White Ink master generated /tmp/label-lab-release-0117-cmyk-master/cmyk-preflight-proof.pdf (151453 bytes, SHA-256 dd808c6d8b13d39cf39a24985b3089a3eba6072b8f053580400f8fd5892d4be0); the drawing contains 0.1 0.2 0.3 0.4 k and the White Ink separation/DeviceCMYK alternate, with the same invalid mntr output intent.
- evidence: https://www.pdflib.com/pdf-knowledge-base/pdfx-output-intents/ and https://www.antenna.co.jp/AHF/help/en/ahf-pdf.html#pdfx explicitly require printer-class profiles and prohibit monitor-class profiles as PDF/X output intents. This demonstrates a defect; pdfinfo subtype identification is not compliance certification.
- evidence: no Acrobat, pdfToolbox, pdfaPilot or PitStop validator found in application, user, Adobe support or CLI locations. Ghostscript and Poppler render/inspect but do not certify PDF/X-4; veraPDF validates other PDF standards. callas needs activation/trial registration; no signup or license acceptance attempted. PDF Oxide's inspected PDF/X validator does not examine the output ICC class and cannot certify this gate. No user files uploaded.
- ruling: obtain Blue Label Digital's approved CMYK printer-class (prtr) output ICC or explicitly approved output condition, including embedding/distribution permission, and a genuine independent PDF/X-4 preflight pass. Retain sRGB source characterization for RGB artwork separately when replacing the intent; preserve exact CMYK fills and White Ink overprint. Local generic ColorSync/Adobe profiles do not establish this printer's silver-film condition. Do not change ICC class bytes, substitute an arbitrary profile, remove the PDF/X claim as a workaround, or publish this candidate.
- delta: docs/plans/cmyk-export.md now records the confirmed defect and prerequisites instead of calling it a speculative preflight risk. Tracked at https://github.com/energee/art-files/issues/675. Version remains 0.1.116; Unreleased notes remain queued.
- release: investigation/plan/ledger changes are non-binary-impacting. User authorized eventual publication, but the PDF compliance gate is not satisfied; no version bump, merge, workflow dispatch, tag or release performed.
- resolution (2026-11-04): user explicitly deferred colour-profile embedding and PDF/X output, retaining the original sRGB profile as an unembedded repository asset. The invalid embedding/declaration path is removed for 0.1.117; this supersedes the earlier release-hold ruling without claiming compliance. #675 now tracks the deferred enhancement and its printer-profile/preflight prerequisites.

## 2026-11-04 camera-damping-settled
- finding: [correctness/med] #673 src/three/canScene.ts — residual OrbitControls damping moved the camera on later unrelated preview renders.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/release-0.1.117 @ fix/673-release-readiness
- delta: controls have their own finite settling state. Gesture start/end, keyboard input and change events wake it; after update stops reporting change, an undamped update consumes and clears the tail through OrbitControls' public API. Idle scene renders do not advance controls; final zoom/pan is emitted and disposal removes the keyboard wake listener. Regression tests use real installed OrbitControls, mocking only WebGL and asset loaders.
- evidence: focused camera/PDF suites pass 28 tests across 7 files. Final integrated branch passes all 1942 tests across 186 files with --maxWorkers=4, zero-warning lint, production build including TypeScript, Knip 6.38.0, release metadata against origin/main, and npm runtime audit (0 vulnerabilities). Docs clean install and production build pass. Existing happy-dom fetch-abort diagnostics, Vite large-chunk advisory and docs CSS/metadata warnings remain.
- evidence: real Chromium/WebGL2 class smoke: orbit, tilt, right-button pan, wheel zoom and keyboard pan move the camera; after settling, 20 unrelated render/lighting cycles produce exactly zero position/quaternion/target change. Same-size resize drift is at most 1.11e-16; actual resize preserves quaternion and leaves no later drift. Twelve idle frames cause zero extra scene renders; disposal cancels queued frames and detaches canvas. Tiny keyboard gestures also consume their tail.
- evidence: parent visually exercised actual editor Can view at localhost:5395 with orbit drag and Lighting keyboard changes; Starter label and can render, and no browser errors were recorded. Full-app internal-state instrumentation did not capture the scene, so exact zero-drift measurements above are from the direct real-WebGL CanScene smoke, not the parent UI check. Both smoke browsers/services closed; no runtime scaffolds retained.
- release: binary-impacting; camera fix queued under Unreleased. README, operator export guide, changelog and CMYK plan now distinguish the confirmed #675 defect from certification. All version fields intentionally remain 0.1.116; publication remains blocked on the approved output profile and independent preflight.

## 2026-11-04 release-0117-profile-deferral
- finding: user authorized 0.1.117 publication with colour-profile embedding deferred and the existing profile retained.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/defer-icc-release117 @ release/0.1.117, based on 1108d54a
- delta: combined print PDFs serialize normally without an output ICC, PDF/X Info/XMP declaration or version-header patch. Removed the obsolete pdfx.ts implementation and two metadata-only tests; retained exact CMYK-fill and White Ink coverage. The original 736-byte CC0 sRGB-v2-magic.icc is preserved unchanged in color-profiles/ (SHA-256 af4efe28f6d311799865f325ba39184a2e978b113ca74124d60af7de22b105f4), not bundled or embedded. Docs and #675 now describe embedding/PDF/X as deferred, not a release blocker; Acrobat Overprint Preview must be enabled manually.
- evidence: actual 0.1.117 CLI exports succeeded for a CMYK/White Ink synthetic master and the Lolev master. Read-only PDF inspection confirms producer Label Lab 0.1.117, no OutputIntents, no PDF/X declaration/XMP, exact 0.1 0.2 0.3 0.4 k, named White Ink separation and fill/stroke overprint. Ghostscript tiffsep emits Cyan, Magenta, Yellow, Black and White Ink plates. pdfinfo reports PDF 1.7, one 585.12 x 369.12pt page and no metadata stream. This is functional output proof, not PDF/X certification.
- evidence: on release/0.1.117, all 1940 tests across 186 files pass (--maxWorkers=4), zero-warning lint, TypeScript/production app build, Knip 6.38.0, both release metadata gates (origin/main and --release label-lab-v0.1.116), runtime npm audit (0 vulnerabilities), and docs production build pass. Existing happy-dom fetch-abort diagnostics, Vite chunk-size advisory and docs CSS warnings remain.
- release: binary-impacting; all five version files synchronized at 0.1.117 and Unreleased renamed to the dated 0.1.117 section. Release candidate validated for the user-authorized merge/publication after CI. Colour-profile embedding remains explicitly out of this release; CMYK fills and White Ink are retained.
- publication verification (2026-11-04) @ main c029e3d7ad4424c04184e9f6f2474d40c2312eeb: PR #677 merged after all seven checks passed. No automatic release run appeared; explicit user-authorized workflow_dispatch run 41881478442 succeeded for macOS Apple Silicon, macOS Intel, Windows x64, Linux x64 and Pages deployment. Latest published release is label-lab-v0.1.117, published 2026-11-04T17:57:30Z, with 10 uploaded assets.
- evidence: public latest.json reports 0.1.117 with darwin-aarch64, darwin-x86_64, linux-x86_64 and windows-x86_64. Downloaded all four public updater payloads (8114556, 8411687, 87403000 and 6081782 bytes respectively); their sizes and SHA-256 hashes match GitHub Release asset metadata. Public signature files match their release-asset SHA-256 hashes and the feed signatures. This verifies publication/integrity, not a live installed-updater installation or cryptographic signature validation with the updater public key.
- evidence: https://github.com/energee/art-files/releases/tag/label-lab-v0.1.117 ; https://github.com/energee/art-files/actions/runs/41881478442 ; handoff recorded on PR #677. Final verification adds agent memory only, non-binary-impacting; no additional version bump or release operation required.

## 2026-11-06 issue-queue-run
- finding: 63 open issues at the start of the run: the 59-finding audit (#682-#740) plus #597, #629, #649, #675. #682-#685 already had PRs (#741, #742, #748, #749).
- status: in-progress
- attempts: 1/3
- attempted-in: PRs #751-#763, one per code area. Base is main except: #752 on #742; #755 on #749; #756 and #763 on #748; #759 on #741; #760 on #756.
- delta: 58 issues remain open, and 55 of them carry a `Fixes` line across open PRs (#741, #742, #748, #749 and #751-#763). #697 closes through #763, and #755 is its other half. Closed as won't-fix by maintainer decision: #707, #709, #712, #729, #738. Accepted as done on merge: #733 (#758) and #695 (#755). Left open by maintainer decision: #629 (unhosted), #675 (no printer ICC), #597 (dropped from this queue; plan PR #661 needs real Illustrator).
- evidence: CI passes on the head of every PR #751-#763 (6 or 7 checks each, read from GitHub). Local gates per PR are in each PR body. #763: tsc, lint, knip, build and check-release exit 0; vitest 189 files, 1970 tests.
- evidence: nothing in this run was checked on real WKWebView, Tauri, or by hand; race tests use controlled promises, perf proof is counts. #761's two-record snapshot write ran only against a stubbed IndexedDB. #760 moves PDF builds to a worker; its bytes matched base in Chromium, not in the desktop app.
- open: tests/save-races-dom.test.tsx "Open Master keeps art the label already has" is flaky on origin/main (the file failed 6 of 15 runs under heavy load, and that test failed with the same error on a further run). No issue is filed and the cause is untraced.
- release: nothing merged and no version bumped. Recommend a release once the data-loss fixes land (release-steward.md section 3); that is the user's call.

## 2026-11-06 issue-682-overwrite-check
- finding: [race/high] #682 — Save Master in one tab silently erased another tab's saved master edits; the same blind write applied to a bound .label rewritten outside the app; found by the 2026-11-05 performance and race audit (#682-#740)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/fix-682 @ fix/682-overwrite-check, based on dda449b9
- delta: user chose stop-and-ask, covering .label too. confirmOverwrite (files.ts) compares a bound file's mtime with the tab's baseline before an in-place write and shows a native alert: Save As, Overwrite, Cancel. useFileBaseline replaces useProjectSave's own mtime logic and also serves masters through bindMasterPath, which replaces five direct writes of masterFilePath. A native alert, not a React dialog, because the close prompt's Save would otherwise stack two modals. NSAlert's first button answers Return, so that is Save As; anything but the Overwrite label means cancel. Adds the dialog:allow-message capability.
- evidence: tests/confirm-overwrite.test.ts and #682 tests in tests/save-races-dom.test.tsx were red before the fix (blind writes on cancel and Save As) and green after. Custom-button results read from tauri-plugin-dialog 2.8.3 and rfd 0.17.2 source. Full Vitest 188 files / 1968 tests (--maxWorkers=4), 13 Rust tests (compiling the new capability), tsc, lint, knip@6.38.0 and check-release vs origin/main pass. Not driven in the live desktop app, so the alert itself has not been seen on screen. Desktop only: browser File System Access saves keep today's behaviour.
## 2026-11-06 issue-684-field-draft-commit
- finding: [race/high] #684 — ⌘ commands ran before a focused field's draft committed, so a file omitted what the field showed; found by the 2026-11-05 performance and race audit (#682-#740)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/fix-684 @ fix/684-choicebox-flush, based on 2f065d08
- delta: fields that hold typing until Enter or blur (ChoiceBox, layer name, hex box, layer-row rename, variant name) mark themselves data-draft; commitFieldDraft (keys.ts) blurs that field inside flushSync, called by App's ⌘ key handler, AppMenu's native run, and the window close. A field with no draft keeps focus; ⌘Z stays the field's own undo. The audit's suggested blur-before-every-command was rejected because it would take focus from every plain field on ⌘S.
- evidence: on fix/684-choicebox-flush, new tests in save-races-dom, close-save-master-dom, appmenu-tab-switch-dom and tabs-close-draft-dom were red before the fix (draft missing from the file, no close prompt, window destroyed) and green after; full Vitest 188 files / 1961 tests (--maxWorkers=4), tsc, lint, knip@6.38.0 and check-release vs origin/main pass. Not driven in the live desktop app. Dock Quit is not covered: Rust answers from the set_unsaved flag without asking the webview, so a draft there is lost; it belongs with #683.

## 2026-11-06 issue-685-decode-doc-guard
- finding: [race/high] #685 — a texture, mask or image still decoding landed on the label opened into the same tab; found by the 2026-11-05 performance and race audit (#682-#740)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/fix-685 @ fix/685-decode-doc-guard, based on 2f065d08
- delta: docRun (App.tsx) is bumped when an open installs a document; onTexture, onMask and onLayerImage capture it before their await and drop the result, including an error toast, if it moved. The audit suggested bumping in resetDocument; boot restore calls that on the same untitled document, so art dropped just after launch would be lost, and the bump sits at the open install instead.
- evidence: on fix/685-decode-doc-guard, four #685 tests in tests/save-races-dom.test.tsx were red before the fix and green after. "art dropped during the boot restore survives it" passes before and after, and fails when the bump is moved into resetDocument (mutation check). Full Vitest 187 files / 1958 tests (--maxWorkers=4), tsc, lint, knip@6.38.0 and check-release vs origin/main pass. Not driven in the live desktop app. Two drops on one slot (#686) and adoptMasterAssets (#687) stay open: their decodes are on the same document.
- release: binary-impacting; bullet queued under Unreleased, no version bump.

## 2026-11-06 issue-686-687-706-decode-slots
- finding: [race/medium] #686, #687, #706 — an older decode could replace a newer drop on one slot, a master's art could land on a filled slot or the wrong master, and a legacy v1 open read customImages from a stale render; found by the 2026-11-05 performance and race audit (#682-#740)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/decode-slots @ fix/decode-slot-races, stacked on fix/685-decode-doc-guard
- delta: each drop takes a per-slot run and only the newest commits or reports an error, and clearLoaded bumps the run. An adopt commits through fillEmpty under its own adopt run. A v1 open reads savedAssetsRef.current.customImages. Image layers keep the two-drop race, which #686 does not name.
- evidence: at 35c4d29c, tsc, lint, knip 6.38.0, build and check-release exit 0, and vitest passed 187 files and 1967 tests. New tests in tests/save-races-dom.test.tsx were red before their fixes, except one stated guard. Nothing ran in WKWebView or Tauri. The #706 fix relies on React rendering the restored images before the open reads the ref, which nothing enforces.
- release: binary-impacting; bullets queued under Unreleased, no version bump.
## 2026-11-06 issue-683-hold-quit-during-export
- finding: [race/med] #683 — Quit, Dock Quit and Restart Now during an export were not held back: the export was lost, or the print file could be left truncated; found by the 2026-11-05 performance and race audit (#682-#740)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/fix-683 @ fix/683-hold-quit-during-export, stacked on fix/684-choicebox-flush (same onCloseRequested lines)
- delta: user chose wait-then-quit. Tabs report exporting and exportFailures through onMeta. TabsShell.readyToExit sweeps unsaved tabs, then waits for exports; the window close and DesktopUpdater's beforeRestart both use it, and set_unsaved reports a running export so a Dock Quit is held and routed through the close. If an export fails during the wait the app stays open, because the error is the only sign the file wasn't written. A close during the wait is ignored, so a repeated ⌘Q can't cut a file off; Dock Quit's 5-second repeat still forces through. beforeunload also covers a running export.
- evidence: tests/tabs-exit-export-dom.test.tsx and the use-export-dom failure count were red before the fix and green after. Exit paths audited: w.destroy() and both relaunch_app calls all follow readyToExit. Full Vitest 189 files / 1969 tests (--maxWorkers=4), 13 Rust tests, tsc, lint, knip@6.38.0 and check-release vs the stack parent pass. Not driven in the live desktop app; terminate.rs is a comment change only, and the Dock path is proven only as far as set_unsaved.
- release: binary-impacting; bullet queued under Unreleased, no version bump.

## 2026-11-12 web-app-base-path
- finding: [user request] prove the web build loads and works from the GitHub Pages path /art-files/app/ before it publishes with the next release (phone layout plan, Task 1.3)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/web-app-pages @ build/web-app-pages, measured at 4f7ab4db
- delta: `npm run build -- --base=/art-files/app/`, then `npx vite preview --base=/art-files/app/ --port 4173`, driven in Chrome through chrome-devtools in a fresh isolated tab at http://localhost:4173/art-files/app/. The Starter master renders. Typing in the Name layer's Text field repaints the label and the tab title. File → Export → Export PDF and Export PSD each wrote a file (148,033 bytes starting %PDF-1.7; 2,361,973 bytes starting 8BPS), with the native save dialog replaced in the page by an in-memory stand-in because DevTools cannot drive it. Three workers loaded from assets/ (PDF worker, PSD worker, metalnessMask worker). The Can view renders the can with the edited label; Can.gltf, studio.hdr and buffer.bin returned 200 from /art-files/app/. The tab icon assets/32x32-*.png returned 200 as image/png.
- evidence: 32 requests, every one under /art-files/app/; 30 returned 200 and 2 returned 304 (a repeat fetch of Poppins-SemiBold and of the tab icon, both cache revalidations of files already loaded with 200); no 404. Console: no errors; one Chrome warning (Canvas2D getImageData without willReadFrequently) and three DevTools form-field issues (missing id/name, missing label, interactive element in summary), none related to the base path. Not measured: the real GitHub Pages host, Safari, Firefox, or a phone.
- note: `origin/main` was merged into the branch afterwards (bb63f51f, bringing #790, #792 and #795); the browser measurement was not repeated at the merged HEAD.
- release: non-binary-impacting (README, docs site and agent memory); no bullet queued.
## 2026-11-12 multi-layer-edit
- finding: [UX/med] src/App.tsx, src/components/LayerInspector.tsx — with several layers selected the inspector changed only the last-picked layer ("Editing Brand only (3 selected)"), while drag, nudge, reorder and Delete acted on all of them; user request 2026-11-12
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/multi-edit @ feat/multi-layer-edit, from origin/main 8f245105
- delta: user chose "only shared controls" and "same value for all" for X/Y. src/model/multiEdit.ts holds the rule (sharedPatch): a patch reaches every selected layer that has the control it came from; kind settings reach same-kind layers; name and binding never fan out. App sends inspector changes, label-override resets and Layers-row power/lock through it as one patchLayers edit. In a multi-selection LayerInspector heads the sheet with the count, hides content, binding rows and template settings, shows the kind section only for a same-kind selection, and puts a mixed mark (isMixed) in the badge slot that sets the shown value on all. The sheet passes over page art while another layer is selected. Horizontal guide icons now match Vertical guide's arrows (user request, same session). A variant-source reset still clears one layer, because it rewrites the master.
- evidence: tests/multi-edit.test.ts (13), four tests in tests/layerinspector-dom.test.tsx and one in tests/app-v3-dom.test.tsx were red before their code; the app test was also confirmed red with the fan-out disabled. Driven in the Vite dev build in Chrome: match mark, header lock on two layers, one undo step each. Not driven in the Tauri desktop app.
- release: binary-impacting; bullets queued under Unreleased, no version bump.
## 2026-11-12 quiet-layers
- finding: [UX/med] src/components/LayerList.tsx, LayerInspector*.tsx — audit at the user's request: three look-alike 6px dots on a row (label change, variant change, invalid); a fill value counted as "changed"; a 24px reset slot beside every field; an always-on Changed filter; a 32px trash column empty on unselected rows and repeated on every selected one; eye in the list but power in the sheet for one setting; a right-click menu that repeated Lock and Remove and lacked Hide and reorder; right-click not selecting the row
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/quiet-layers @ feat/quiet-layers, stacked on feat/multi-layer-edit (#773)
- delta: user's framing (2026-11-12): the app is for making labels, so "changed from the master" gets no standing UI. Chosen from mockups: "nothing at rest" and "eye only, full menu". LayerList drops the changed ring, the variant dot and the Changed filter; rows are name, lock-when-locked, eye; the trash column is gone. The row menu selects the row and lists Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master, Remove. LayerRow.changed became LayerRow.overridden (a label design override on a layer the master defines; not a fill value, not a label-only layer), which enables Reset to Master. The inspector header shows Eye/EyeOff and gains Remove. Badge draws an Undo2 reset that shows while its `group/reset` row is hovered or focused; BadgeSlot reserves width only beside a compact (FieldPair) input. Reverses the 2026-10-28 fixed-layer-control-columns choice with the user's agreement.
- evidence: tests rewritten red-first in tests/layerlist-dom.test.tsx, tests/layerinspector-dom.test.tsx, tests/model-rows.test.ts and tests/app-v3-dom.test.tsx. Driven in the Vite dev build in Chrome at 1280x900: clean rows, lock-only-when-locked, the row menu on one line, right-click selecting the row, header eye/lock/trash, reset revealed on focus. Not driven in the Tauri desktop app.
- release: binary-impacting; bullets queued under Unreleased, no version bump.
## 2026-11-12 phone-shell
- finding: [user request] phone shell (phone layout plan, Phase 2)
- status: done (Task 2.7 measured the whole shell; the Phase 2 fix wave closed its three open defects, see below)
- attempts: 1/3
- attempted-in: .agents/worktrees/web-app-pages @ feat/phone-shell, baseline measured at 457e6ead, after measured at 93ac0cd3 (8d918ffd landed mid-run: a touch-only change to the reset buttons, which no measured state shows)
- delta: baseline. Procedure from the plan's Task 2.1 Step 2, run on `npm run dev -- --port 5181 --strictPort` in Chrome through chrome-devtools in a new isolated tab: emulate light scheme and the viewport, clear localStorage, reload, wait for the label, set the state by script, run the measure script. During the run 5cf94e39 landed (src/usePhoneLayout.ts and two test files, imported by nothing), so the measured app is the same at either revision.
- evidence (phone 390x844x3,mobile,touch, fresh): `{"viewport":"390x844","preview":"113x71","pane":"134x756","layers":"256x844","layersState":"expanded","inspectorSide":null,"pageScroll":"390/390","smallestTarget":{"px":13,"what":"Untitled"},"under44":29,"under44List":[{"px":13,"what":"Untitled"},{"px":15,"what":"Add layer"},{"px":16,"what":"Label"},{"px":16,"what":"Mask"},{"px":18,"what":"Zoom percentage"},{"px":20,"what":"Layers"},{"px":20,"what":"File"},{"px":20,"what":"Edit"},{"px":20,"what":"Layer"},{"px":20,"what":"New tab"},{"px":20,"what":"Ruler settings, current unit in"},{"px":23,"what":"Master"},{"px":23,"what":"Warning"},{"px":23,"what":"Style"},{"px":23,"what":"Name"}],"smallestFieldFont":9.75}`
- evidence (phone, selected, first Layers row "Warning"): `{"viewport":"390x844","preview":"2x2","pane":"1x756","layers":"256x844","layersState":"expanded","inspectorSide":"right","pageScroll":"390/390","smallestTarget":{"px":13,"what":"Untitled"},"under44":67,"under44List":[{"px":13,"what":"Untitled"},{"px":15,"what":"Add layer"},{"px":15,"what":"Uppercase"},{"px":15,"what":"Outer stroke"},{"px":16,"what":"Label"},{"px":16,"what":"Mask"},{"px":18,"what":"Zoom percentage"},{"px":20,"what":"Layers"},{"px":20,"what":"File"},{"px":20,"what":"Edit"},{"px":20,"what":"Layer"},{"px":20,"what":"New tab"},{"px":20,"what":"Ruler settings, current unit in"},{"px":20,"what":"<input id=\"warning-size\" data-slot=\"input-group-control\" inp"},{"px":20,"what":"<input id=\"warning-min-character-height\" data-slot=\"input-gr"}],"smallestFieldFont":9.75}`
- evidence (phone, menu, File menubar trigger open): `{"viewport":"390x844","preview":"113x71","pane":"134x756","layers":"256x844","layersState":"expanded","inspectorSide":null,"pageScroll":"390/390","smallestTarget":{"px":13,"what":"Untitled"},"under44":38,"under44List":[{"px":13,"what":"Untitled"},{"px":15,"what":"Add layer"},{"px":16,"what":"Label"},{"px":16,"what":"Mask"},{"px":18,"what":"Zoom percentage"},{"px":20,"what":"Layers"},{"px":20,"what":"File"},{"px":20,"what":"Edit"},{"px":20,"what":"Layer"},{"px":20,"what":"New tab"},{"px":20,"what":"Ruler settings, current unit in"},{"px":20,"what":"New Tab⌘N"},{"px":20,"what":"Open Label…⌘O"},{"px":20,"what":"Close Tab⌘W"},{"px":20,"what":"Save Label⌘S"}],"smallestFieldFont":9.75}`
- evidence (desktop 1280x800x1 screenshots, each pair two full runs, compared with the Task 2.7 Step 3 script): before-fresh vs before-fresh-2: 0 differing pixels; before-selected vs before-selected-2: 0 differing pixels. Noise floor 0. Files in .agents/mockups/phone-shell/ (gitignored), plus before-phone-{fresh,selected,menu}.png for reference.
- note: on the phone the inspector covers the pane: with a layer selected the preview is 2x2 and the pane 1px wide. The smallest field font is 9.75px. No sideways page scroll in any state.
- release (baseline commit): non-binary-impacting (agent ledger only); no bullet queued.
- delta (after, 93ac0cd3, same procedure, same port and tab setup): preview 113x71 → 369x233 (390x844 fresh), 2x2 → 369x233 (selected); pane with a layer selected 1x756 → 390x315; smallest target 13 → 44; under44 29/67/38 → 0/0/0 (fresh/selected/menu); page scroll 390/390 → 390/390; smallest field font 9.75 → 16.
- evidence (after, table): 390x844 fresh: Layers collapsed, page 390/390, under44 0, font 16 (met). Fresh then Layers opened by script: Layers 256x844 (met). Fresh with `sidebar_width` 520 saved: Layers 331.5px = exactly 85% of 390, the cap (met; the plan's "331" is that cap rounded down). Selected: sheet bottom, pane 390x315, preview 369x233, Layers collapsed, under44 0 (met). Menu (☰ then File): under44 0 (met). 320x568 selected: pane 320x163 (met). 844x390 selected: sheet right, page 844/844, under44 0, pane 544x241 (met). 820x1180 mobile,touch selected: Layers expanded, sheet right, font 16, under44 2 (missed: the Uppercase and Outer stroke switches, drawn 26x15 with a 44x45 tap box the script cannot see; the box hits 64 of 81 grid points, the misses being its outer column at the sheet's padding).
- evidence (desktop 1280x800x1, mouse, Task 2.7 Step 3 script): before-fresh vs before-fresh-2 0; before-selected vs before-selected-2 0; before-fresh vs after-fresh 0; before-selected vs after-selected 350. After run-to-run: fresh 0; selected run 1 vs run 3 0, run 2 an outlier (2,825 pixels, guide lines and toolbar edges a subpixel apart, a capture before layout settled). The 350 are all outside the label canvas, in x 980-1279, y 774-799 (the strip where the preview toolbar used to run under the inspector), at most 21 grey levels; 0 inside the canvas. Removing only the toolbar's `margin-right: 300px` in the live page gives 0 differing pixels against before-selected, so #794 (merged from main after the baseline) explains all 350.
- evidence (stacking, 390x844, layer selected, by elementFromPoint): Layers open over the sheet: 442/442 grid points in the sheet's region inside the Layers panel hit Layers (z 40 over the sheet's 30); 781/781 points right of the panel hit the backdrop; a backdrop tap closes Layers and keeps the sheet. Closed Layers (with or without the 520 saved width) sits at x -256..0 (or -520..-188), inert, 0 grid hits, 0 focusable. The row menu (6 items, 429-722, over the sheet), the Master and Font select popups, and every ☰ submenu (File to 531, View to 670) are on top at each enabled item's centre; disabled items have pointer-events none.
- evidence (toolbar, 390x844 selected): toolbar 417-464, sheet from 464.2; every toolbar control hits itself at its centre; no gap. 844x390 selected: Undo and Redo at x 117-209, clear of the sheet (544+), each hits itself when enabled and Undo works by a tap at its centre.
- evidence (tablet 1024x768 mobile,touch): fresh under44 0, font 16; selected, sheet scrolled top to bottom: only the two switches, 0 clipped fields of 25, sheet 300/300, page 1024/1024.
- defect (fixed in the fix wave below): select options are 23px tall on touch (`select-item` in src/components/ui/select.tsx has no `touch:min-h-tap`): Master picker and Font popups. The measure script does not count role=option.
- defect (fixed in the fix wave below): View-menu check items (Label, Mask, Rendered, Can, One Can, Four-Pack, Layers, Rulers, Guides) are 19.5px tall on touch (`menubar-checkbox-item` and `menubar-radio-item` in src/components/ui/menubar.tsx have no `touch:min-h-tap`).
- defect (fixed in the fix wave below): at 320x460 (an iPhone SE's small viewport) with a layer selected the pane is 320x104, under the 150 floor. At 320x568 it is 163.
- note: the 100% preview fits the label to the pane's width, so at 320x568 (label 189 tall in a 163 pane) and 844x390 (330 in 241) the bottom of the label is out of view until you zoom or pan.
- left under 44px: the two switches (44x45 tap box), reset buttons when shown (sized in Phase 4), inactive tabs' hover-only close button.
- not measured (needs a real phone): the on-screen keyboard over a focused field in the bottom sheet (iOS and Android), whether iOS zooms on focus in the rich-text field, Safari's toolbars against `svh`, real long-press and drag.
- release: binary-impacting; two bullets queued under [Unreleased].
- fix wave (Phase 2 final review), measured on the working tree over 61cba490 with `npm run dev -- --port 5184 --strictPort`, Chrome through chrome-devtools in a new isolated tab, same procedure, mobile+touch emulation:
- evidence (A, preview pane with a layer selected, before → after, px): header and tab strip 102 at every size; toolbar 47 (Label) and 91 (Rendered, Can; 93 for Can at 320 wide, wrapped to two rows). 390x664: sheet 298.8 → 298.8, pane Label 216.2 → 216.2, Rendered 172.2 → 172.2, Can 172.2 → 172.2 (45svh still wins). 375x553: sheet 248.8 → 208, pane Label 155.2 → 196, Rendered 111.2 → 152, Can 111.2 → 152. 320x460: sheet 207 → 180 (the floor), pane Label 104 → 131, Rendered 60 → 87, Can 58 → 85. Toolbar bottom equals sheet top in every cell; page scroll equal to the width in every cell.
- change (A): one custom property on :root, `--bottom-sheet-height: clamp(180px, calc(100svh - 345px), 45svh)` (345 = 102 + 93 + 150); the sheet's `data-[side=bottom]:h-(--bottom-sheet-height)` and the section's `mb-(--bottom-sheet-height)` both read it.
- evidence (B, 390x844 touch, the measure script now counting button, a[href], input, select, textarea and the roles button, tab, menuitem, menuitemcheckbox, menuitemradio, option, switch, checkbox, combobox, slider): fresh under44 0 (12 counted), font 16, page 390/390; selected under44 0 (19), font 16, pane 390x315, preview 369x233; ☰ → File under44 0 (25, 14 menuitems); ☰ → View under44 0 (30; 10 menuitem, 9 menuitemcheckbox, every check item 44 tall); Font select open under44 0 (27, 3 options at 44). Also measured: Style field suggestions 44 (were about 22); command palette items 44 (40 items); Save Master review with two overrides: "Promote all" and both rows 44, 0 of 6 dialog controls under 44.
- defect found and fixed in the wave: with 44px rows the ☰ View submenu (652 tall) no longer fit Base UI's fallback below its trigger and was placed to the right, 225-394 on a 390 screen, scrolling the page sideways (395/390). Submenus on a phone now keep their side and shift back on screen (`collisionAvoidance: { side: "shift" }` on DropdownMenuSubContent while usePhoneLayout says phone; a desktop keeps Base UI's flip, so Bind to layer… submenus at the window's right edge still open to the left): View 60-229, File/Edit/Layer 216-385, page 390/390 with each open; every enabled View row hits itself at its centre (12 of 14; the 2 misses are the disabled One Can and Four-Pack).
- evidence (toasts, 390x844, layer selected): before, the bottom stack followed the pane's centre (left 195px) inside Sonner's full-width phone layout and ran off the right edge (toast 195-546 of 390). After, under 768px wide it sits at the top centre with Sonner's own placement: toast 16-367 x 16-70, clear of the sheet (top 464).
- evidence (desktop 1280x800x1, mouse, screenshots of HEAD 61cba490 before the wave vs the finished tree): fresh 0 differing pixels; selected 0. Both runs in the browser's own (dark) scheme. Files fw-before-*.png, fw-after-*.png in .agents/mockups/phone-shell/.
- accepted limits: the preview is under 150px where the 180px sheet floor wins (320x460: 131 Label, 87 Rendered, 85 Can); visible reset buttons stay under 44px until Phase 4; the ruler corner covers the first 24px of each ruler on touch; double-click rename is unavailable in the phone layout; 100% zoom fits the label's width only (Phase 3); content behind the Layers overlay stays in the Tab order (the inspector sheet portals to <body>, outside any one wrapper, and the Layers toggle lives in the header inert would cover).
- fix wave re-review: submenu shifting is phone-only (desktop keeps Base UI's flip). Desktop 1280x800 mouse, Warning selected, Bind to layer… → Background open: on 61cba490 (a detached worktree on port 5185) and on the fix both menus at the same rects (root 1102-1206 x 600-782, submenu flipped left 1009-1105 x 600-685); screenshots 0 differing pixels in the sheet and menu column (x 980 and right) against a second baseline run, the rest is the canvas pane's run-to-run noise (2685 pixels between two baseline runs, 2122 baseline vs fix, at most 16 grey levels). Phone 390x844 touch: Add layer → Text leaves Layers closed, the sheet at the bottom and focus on the Layers toggle; Escape closes the overlay and keeps the sheet; ☰ View submenu 60-229, page 390/390. Escape is now heard on <html> as it bubbles, so a list drag's cancel, a field, a menu or a modal dialog keeps its Escape.
- not measured (needs a real phone): the on-screen keyboard over a focused field in the bottom sheet (iOS and Android); whether iOS zooms on focus in the rich-text field; Safari's toolbars against `svh`; real long-press and drag; tapping a showing reset actually resets on iOS.

## 2026-11-12 phone-gestures
- finding: [user request] canvas touch gestures (phone layout plan, Phase 3)
- status: done (one open defect: the double-tap word selection below)
- attempted-in: .agents/worktrees/web-app-pages @ feat/phone-gestures, measured at 0d3575b4 (both probe runs finished before f638c464 landed; it adds `pinchView` to src/useZoomPan.ts, called by nothing, so the app is the same at either revision; the Step 4 measures ran at f638c464)
- delta: baseline. `npm run dev -- --port 5190 --strictPort`, then `node .agents/mockups/phone-gestures/probe.mjs http://localhost:5190/ .agents/mockups/phone-gestures before` (and again with label `before-2`). The probe is the plan's Task 3.1 Step 2 script verbatim (headless Chrome at /Applications/Google Chrome.app over CDP on port 9333, real Input.dispatchTouchEvent); each run took 67s. Outputs in .agents/mockups/phone-gestures/ (gitignored).
- evidence (fresh, 390x844 touch): coarse true; transform `translate(0px, 0px) scale(1)`; corner34 `BUTTON[Ruler settings, current unit in][popover-trigger]`; sheet [21, 343.1, 369, 232.8] in pane [0, 102, 390, 695].
- evidence (pan, one finger on the pasteboard at 195,132 at 200%): before.transform `translate(-195px, -347.5px) scale(2)`; after.transform the same; pointercancel 1; down `touch:DIV@195,132`; pageZoom 1; undo 0.
- evidence (pinch, two fingers spread 80 → 200px over the sheet): after.transform `translate(0px, 0px) scale(1)` (unchanged); after.pageZoom 4.614 (the page zoomed), pageScroll [0,0,136,258]; pointercancel 2; undo 0.
- evidence (drag, description selected, finger at its centre 47.7,197.3 moved +30,+20): down `touch:SPAN[tick 1,0]@48,197`; outline [36,186,23.3,22.6] → [36,186,53.2,22.6] (a resize, x unchanged, not a move); undo 1.
- evidence (secondFinger): midDrag outline width 45.3; after a second finger lands on the sheet and the first moves back, outline [36,186,8.8,22.6]; downs `touch:SPAN[tick 1,0]@48,197`, `touch:CANVAS@206,310`; transform scale 1; undo 1.
- evidence (pinchOnLayer): downs `touch:SPAN[tick -1,0]@38,197`, `touch:SPAN[tick 1,0]@58,197`; outline 23.3 → 8.8 wide; transform scale 1; undo 1.
- evidence (liftOne): pinched pageZoom 5, pageScroll [0,0,121,240]; after lifting one finger and moving the other, pageZoom 5, pageScroll [0,0,156,128]; end pageZoom 5, [0,0,182,128]; transform scale 1 throughout.
- evidence (doubleTap-description): dblclick 1, click 2 → 4, editing false, both downs `touch:SPAN[tick 1,0]@48,197`.
- evidence (doubleTap-warning): dblclick 1, editing true, focus `DIV[contenteditable]`, downs `touch:CANVAS@336,270` ×2.
- evidence (resize, bottom-right tick): tickSize [6.5, 6.5]; tickPlus14 `CANVAS`; down `touch:SPAN[tick 1,1]@59,208`; outline 23.3 → 45.3 wide; undo 1.
- evidence (guide, drag from the top ruler at x+150): guides 0 → 0; pointercancel 1; down `touch:DIV@150,114`.
- evidence (split, drag from the sheet's left edge +100): split "0" → "28"; down `touch:SPAN@23,460`.
- evidence (corner, tap at pane 34,34): popover true; down `touch:BUTTON[popover-trigger]@34,136`.
- evidence (can): orbitChanged true, pinchChanged true, panChanged true; zoom ["100", "250"]; pageZoom 1.
- evidence (fit, description selected): 390x844 whole true, pane [0,102,390,315.2], sheet [21,153.2,369,232.8]; 320x568 whole false, pane [0,102,320,196], sheet [21,122,299,188.6]; 844x390 whole false, pane [0,102,544,241], sheet [21,122,523,329.9].
- evidence (desktop 1280x800 mouse): coarse false; wheel.transform `translate(-768px, -532.875px) scale(2.5)`, zoomField 250; rightDrag.transform `translate(-828px, -572.875px) scale(2.5)`, contextmenu 1; doubleClick.editing true, focus `DIV[contenteditable]`, dblclick 1.
- evidence (run to run, before.json vs before-2.json, every field compared): identical except the browser's own page zoom after a pinch: pinch.after.pageZoom 4.614 vs 4.979, pageScroll [136,258] vs [144,269]; liftOne pageZoom 5 vs 4.614 in all three readings, pageScroll offsets differ by up to 44px. Every app reading (transform, zoomField, outline, undo, events, split, guides, popover, fit, can, desktop) matched exactly. Noise floor: the browser pinch-zoom level (about 4.6 to 5) and its visual-viewport offsets.
- evidence (desktop screenshots, Task 3.7 Step 4 script): before-desktop-fresh vs before-2-desktop-fresh 0 differing pixels; before-desktop-selected vs before-2-desktop-selected 8 differing pixels. Noise floor 0 and 8.
- evidence (Step 4, Phase 2 Task 2.1 procedure, chrome-devtools in a new tab, 390x844x3 mobile touch, light, port 5190, fresh): `{"viewport":"390x844","preview":"369x233","pane":"390x695","layers":"256x844","layersState":"collapsed","inspectorSide":null,"pageScroll":"390/390","smallestTarget":{"px":44,"what":"Layers"},"under44":0,"under44List":[],"smallestFieldFont":16}`
- evidence (Step 4, selected, first Layers row): `{"viewport":"390x844","preview":"369x233","pane":"390x315","layers":"256x844","layersState":"collapsed","inspectorSide":"bottom","pageScroll":"390/390","smallestTarget":{"px":44,"what":"Layers"},"under44":0,"under44List":[],"smallestFieldFont":16}`
- release (baseline commit): non-binary-impacting (agent ledger only); no bullet queued.
- measured at 89f25c4b (Task 3.7; app code identical to d2bf0f11, the last code commit). Same server (`npm run dev -- --port 5190 --strictPort`) and the same probe, label `after-final`; the baseline scenarios are unchanged in it, and the scenarios Tasks 3.2 to 3.6 added ran too. Task 3.7 added three: `layout-fresh` and `layout-selected` (the Phase 2 Task 2.1 measure script verbatim, inside the probe's tab, which also clears IndexedDB) and `desktop.short` (1440x560, mouse, 100%). Run took 118s. Output .agents/mockups/phone-gestures/after-final.json.
- delta (before → after, 390x844 touch):
  - pan: transform unchanged `translate(-195px, -347.5px) scale(2)`, pointercancel 1 → `translate(-255px, -427.5px) scale(2)` (exactly −60, −80), pointercancel 0; pageZoom 1; undo 0.
  - pinch: transform scale 1, pageZoom 4.614 (the page zoomed) → zoomField 250, `translate(-308.25px, -536.25px) scale(2.5)` (capped), pageZoom 1; undo 0.
  - drag (description, +30,+20): resized to 53.2 wide → moved, outline [36,186,23.3,22.6] → [65.7,205.8,23.3,22.6] (+29.7, +19.8, size unchanged); undo 1.
  - secondFinger: outline 8.8 wide, scale 1, undo 1 → layer back where it was (outline [-23.9,189.5,32.5,31.5] is [36,186,23.3,22.6] at the new view), scale 1.39271, undo 0, pageZoom 1, selected [description].
  - liftOne: page zoom 5 and app scale 1 → pinched `translate(-308.25px, -536.25px) scale(2.5)`, after lifting one finger and moving the other 60 left `translate(-368.25px, ...) scale(2.5)`; pageZoom 1.
  - pinchOnLayer (fingers at the 23.3px layer's centre ±10): both fingers on the side ticks, outline → 8.8 wide, undo 1 → still both on the side ticks (`SPAN[tick -1,0]`, `SPAN[tick 1,0]`), outline → [-33.6,186,93,22.6] (the first finger's resize), scale 1, undo 1. Not the brief's expectation (undo 0, scale above 1): a first finger on a resize tick keeps its gesture and an extra finger is ignored by design (`useZoomPan.ts` `onTouchDown`, OWNS_ITS_FINGER). A pinch that starts on the layer's body is `pinchSecondOnLayer`: undo 0, scale 2, both layers unmoved.
  - doubleTap-description: editing false (both taps landed on a tick) → editing true, focus `DIV[contenteditable]`, but selectionText "HOPS" (the first word of "HOPS\n..." is selected). OPEN DEFECT, present since the Task 3.6 runs (task36.json, task36-fix.json); doubleTap-warning and doubleTap-name read "", and desktop double-click reads "".
  - doubleTap-warning: editing true → editing true, selectionText "".
  - doubleTap-name (added): editing true, selectionText "", edited "Edit name text".
  - slowTaps-description, doubleTapPasteboard, sloppyTap-name-5 and -8 (added): editing false; the sloppy taps do not move Name, undo 0. tapThenDrag-description: moved +29.7, +19.8, editing false. pinchThenTap-warning: editing false. tenTaps-name: Name selected after all ten.
  - tapAfterPan (added): the pan's own click is swallowed (pane 0, sheet 0); a later tap reaches the pane, then the sheet.
  - secondFingerMove (added): undo 0, view pinched to 2.00905, nothing selected. pinchSecondOnLayer (added): undo 0, Name and Description outlines unchanged, scale 2.
  - resize: tickPlus14 `CANVAS` → `SPAN[tick 1,1]`; tickSize [6.5,6.5] both; outline 23.3 → 45.3 wide both; undo 1.
  - guide: guides 0, pointercancel 1 → guides 1, pointercancel 0.
  - split: "28" → "28". corner: popover true → popover true (deferred, unchanged).
  - can: unchanged, orbit/pinch/pan all changed the view, zoom ["100","250"], pageZoom 1.
  - fit (description selected): 390x844 whole true → true, sheet [21,153.2,369,232.8] both; 320x568 false, sheet [21,122,299,188.6] → true, sheet [31,122,279,176] in pane [0,102,320,196]; 844x390 false, sheet [21,122,523,329.9] → true, sheet [107.3,122,350.3,221] in pane [0,102,544,241].
- delta (phone layout, Phase 2 Task 2.1 script, 390x844): fresh and selected identical to the Step 4 baseline above (preview 369x233; pane 390x695 fresh, 390x315 selected; pageScroll 390/390; under44 0; smallestFieldFont 16; inspector bottom when selected).
- delta (desktop 1280x800, mouse): wheel `translate(-768px, -532.875px) scale(2.5)`, rightDrag `translate(-828px, -572.875px) scale(2.5)`, doubleClick editing true, focus `DIV[contenteditable]`, outline [308.4,271.6,37.3,36], selectionText "": all identical to before.json. coarse false.
- delta (desktop screenshots, Step 4 script): before vs before-2: fresh 0, selected 8 (noise, at 910..911,76..81). before vs after-final: fresh 0, selected 0.
- delta (short desktop window 1440x560, mouse, 100%, the one intended desktop change): whole label in the pane, sheet [500.1,81.8,716.9,452.2] in pane [256,61.8,1184,472.3]. Not measured at the baseline revision (the probe gained this scenario in Task 3.7); the 320x568 and 844x390 fit rows show the before.
- not built (open): the compare divider and the ruler guide handles keep their small size on touch (a 44px band took presses from small layers); on touch the ruler corner still covers the first 24px of each ruler (corner34 still the Ruler settings button); a tap on empty sheet inside a handle's 44px reach does nothing.
- not measured (needs a real phone): real finger slop against the 10px drag threshold and the 300ms double-tap; palm rejection and system gesture cancels (pointercancel from the OS); pinch feel and the zoom limits under a real hand; whether the on-screen keyboard opening shifts the label or strands the in-place editor's toolbar; iOS Safari's own double-tap-to-zoom and edge-swipe navigation against `touch-action: none`; a real finger's touch radius (larger than the probe's 4px); rotating mid-pinch; the Can view by finger on a real GPU.
- release blocker (needs a real iPhone): double-tap now opens the editor from our own tap counter only (a touch `dblclick` is ignored), so it must be confirmed on a real iPhone that BOTH pointerups of a double-tap reach the sheet under `touch-action: none`; if iOS Safari drops one, double-tap opens nothing. Emulation cannot show this.
- known limits (phase review fix wave): a selected layer flush with the label edge loses the part of its handles' outward touch reach that falls outside the sheet (the sheet is `overflow-hidden`); a layer whose every handle reach lies over another layer cannot be resized by finger (the inspector's size fields are the fallback); Redo re-applies a drag that Escape or a second finger cancelled (existing Escape behaviour, easier to reach on touch); Review Focus 2, a resting finger while another taps, is built (a pinch waits for a finger to leave the 10px slop) but must be checked on a real phone.
- release: binary-impacting (src/App.tsx, src/components/PreviewCompare.tsx, src/components/touchPress.ts (was doubleTap.ts), src/components/previewOverlay.ts, src/layout.ts, src/three/canScene.ts, src/useZoomPan.ts); four bullets queued under [Unreleased] in 89f25c4b; no version bump. `node scripts/check-release.mjs feat/phone-shell` passes.
- checks at 89f25c4b (app code as d2bf0f11): `npx tsc --noEmit`, `npm run lint`, `npx --yes knip@6.38.0` clean; `npm test` 215 files, 2364 tests passed; docs-site `types:check` and `build` pass.
- checks re-run at 241a7ce9 (after the touch-press fixes 57a224da, 1e01c38e, 241a7ce9): `npx tsc --noEmit`, `npm run lint`, `npx --yes knip@6.38.0` clean; `node scripts/check-release.mjs feat/phone-shell` passes; `npm test` 215 files, 2374 tests passed. The docs-site checks were not re-run. The probe was not re-run either: every probe reading above was taken at the commit it names (0d3575b4 for the baseline, 89f25c4b for `after-final`). The pinch slop added in 1e01c38e changes the probe's pinch readings: the pinch now starts where the fingers are when one leaves the 10px slop, so the normal `pinch` scenario reads about 2.04x instead of the 2.5 cap; not re-measured here.

## 2026-11-13 phone-gestures-remeasure
- finding: [user request] re-measure the canvas touch gestures after the review fixes (57a224da, 1e01c38e, 241a7ce9, aa232141..fcaee3d1)
- status: done (measure only; no product code, tests or docs changed)
- attempted-in: .agents/worktrees/web-app-pages @ feat/phone-touch-paths, measured at fcaee3d1 (= feat/phone-gestures)
- delta: `npm run dev -- --port 5197 --strictPort`, then `node .agents/mockups/phone-gestures/probe.mjs http://localhost:5197/ .agents/mockups/phone-gestures remeasure` (169s). Every scenario compared field by field against the newest earlier file holding it (after-final.json, task36-r3.json or task36-wave.json). Output .agents/mockups/phone-gestures/remeasure.json (gitignored).
- delta (identical to the last reading): fresh, pan, tapAfterPan, drag, slowTaps-description, doubleTapPasteboard, tapThenDrag-description, sloppyTap-name-5/-8, tenTaps-name (Name after all ten), doubleTapEdited-name, resize, resizeOutside, restingTap, guide, split, corner, can, fit, layout-fresh, layout-selected, pinch (2.04082, as task36-wave), pinchOnLayer (2.5, undo 0, as task36-wave); doubleTap-description, -name and -warning: editing true, editors 1, focus `DIV[contenteditable]`, selectionText "", that layer selected (the "HOPS" word selection above stays fixed).
- delta (changed, the pinch now starts from where the fingers are once one leaves the 10px slop, so the zoom is smaller; layers and undo unchanged): secondFingerMove 2.00905 → 1.81647 (undo 0); pinchSecondOnLayer 2 → 1.90476 (undo 0, both layers unmoved); secondFinger 1.39271 → 1.31294 (Description back at its start fraction, undo 0); liftOne 2.5 → 2.04082 (then pans 60px with the one finger, as before); pinchThenTap-warning 1.15123 → 1.0877 (editing false).
- delta (added scenarios): secondFingerStill (Name selected, dragged 30px, a second finger touches the pasteboard at 195,132 and lifts still, then the first lifts): view unchanged, Name moved +29.8,0, undo 1. pinchDuringDrag (Name dragged 20px, second finger on the pasteboard, fingers spread 20px each): the drag carried on until the frame where the fingers had travelled 10px (Name displaced +23.7,+8.1 the frame before; the drag snaps), then Name went back (shift under 0.1 sheet px), undo 0, view 1.08363. restingTapLayer (finger resting on the pasteboard, second finger taps Name): view unchanged, nothing selected (the extra finger is ignored), undo 0. lockedDrift-name / -none (press on locked Warning, 12px drift): selection [name] / [] unchanged, undo 0. tapHandleTap-name (tap Name, tap its top-middle tick over bare stock, tap Name, 246ms): editing false; the tick took its tap (pointerup on the tick), Chrome's dblclick ignored. rendered (Rendered view): one-finger, pinch and two-finger drags each change the pane, zoom 100 → 250 → 238, pageZoom 1, page scroll 0. canPage: pageZoom 1 and page scroll 0 after every gesture, zoom 100 → 250 → 236 (a parallel two-finger drag also moves the Can camera's distance; canScene.ts untouched since 89f25c4b).
- delta (desktop 1280x800 mouse): wheel `translate(-768px, -532.875px) scale(2.5)`, rightDrag `translate(-828px, -572.875px) scale(2.5)`, doubleClick editing true, selectionText "", short whole true: identical to before.json and task36-r3.json. Added: a click on Description selects it; a click on the pasteboard deselects. Screenshots vs before.json's: fresh 0 px, selected 0 px (noise floor 0 and 8).
- unexpected: none.
- not measured (needs a real phone): the list under phone-gestures above still stands (finger slop and the 300ms window under a real hand, palm rejection and OS cancels, pinch feel, the on-screen keyboard, iOS double-tap-zoom and edge swipes, real touch radius, rotating mid-pinch, the Can view on a real GPU), plus the release blocker that both pointerups of a double-tap reach the sheet on iOS Safari, and a resting finger while another taps.
- release: non-binary-impacting (agent ledger only); no bullet queued.
## 2026-11-13 phone-touch-paths
- finding: [user request] touch paths for hover, right-click, double-click and keyboard actions (phone layout plan, Phase 4)
- status: done (Task 4.7 measured the finished phase at 3f17a084; app code as 66e1bbe4)
- attempted-in: .agents/worktrees/web-app-pages @ feat/phone-touch-paths, measured at 0b65513c (baseline) and 3f17a084 (after)
- delta: baseline. `npm run dev -- --port 5191 --strictPort`, then `node .agents/mockups/phone-touch-paths/probe.mjs http://localhost:5191/ .agents/mockups/phone-touch-paths before` (and again with label `before-2`). The probe is the plan's Task 4.1 Step 2 script verbatim, assembled from phone-gestures/probe.mjs lines 1–233 (first five comment lines replaced) and 643–681; headless Chrome over CDP on port 9333, real Input.dispatchTouchEvent at 390x844 (844x390 where named), mouse and keys at 1280x800. Each run took 102s. Outputs in .agents/mockups/phone-touch-paths/ (gitignored).
- evidence (longPress, 800ms hold on Name): during.menu the seven items (Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master, Remove); during.selected [] (not ["name"] as predicted); during.overlay "expanded", click 1, contextmenu 0; after the lift: selected ["name"], overlay "collapsed", click 2, menu still open.
- evidence (longPressDrag, hold then +100px): moved.menu the seven items; order unchanged; reordered false (predicted true); undo 0.
- evidence (dragReorder, swipe +100px): order name moved two places down (warning, styleLine, description, abv, name, …); reordered true; undo 1.
- evidence (gripReorder): grip null (no [data-grip]).
- evidence (listScroll, 844x390, row Name, swipe −150px): list [0, 466, 390] (scrolls, 76px of travel); byName scrolled 0, reordered false (predicted true), menu 0; byEye scrolled 76 (the whole travel), reordered false, menu 0.
- evidence (rename, long-press then tap Rename): opened.renaming true, renameFocused false, overlay "collapsed", click 3; `name` absent (the typed "X" and Enter reached no field; the row was still renaming).
- evidence (selectMode): menu has no "Select" (the seven items).
- evidence (masterRemove): [] (no library entries in a fresh browser).
- evidence (inspectorScroll): byLabel scrolled 0; byInput scrolled 0; touchAction "none"; undo 1. Probe artefact on byInput: the X field's centre is at y 1275, below the 844 viewport, so that finger lands on HTML (scratch diagnostic, below). byLabel is a real reading: the first scrub label (Size, at 23,777) takes the drag, and its scrub is the undo step.
- evidence (reset, Name, X/Y/title/placeholder set; no #name-suffix field): two resets (X, Y), 20x20 (rect 19.5x19.5), opacity "0", pointerEvents "none", hitsItself false, overlaps []; xBefore "1", xAfter "1" (the tap did nothing).
- evidence (fieldPair-390x844): sheet 390/390; X [52,633,124], Y [237,633,124] side by side; resetX [26,645,20]. fieldPair-844x390: sheet 300/300; X [596,173,79], Y [736,173,79]; resetX [570,186,20].
- evidence (guideRemove): × 11.4x11.4, opacity "0", pointerEvents "none", hitsItself false; guides 1, after 1.
- evidence (metallic): Metallic 44x44 opacity "1", Stroke: metallic 44x44 opacity "0.4"; both hitsItself false and before = after "true". Probe artefact: both sit at y 1484 and 1601, below the viewport inside the scrolled sheet, so the tap missed; not a reading of the control.
- evidence (tabClose, two tabs): inactive × 13x13 (::after 26x26) opacity "0", pointerEvents "none"; active × 13x13 (::after 26x26) opacity "0.4", hitsItself true; rightOf (23px right) null; the tap 10px right of the active × closed the tab: before 2, after 1 (predicted unchanged); dialog null.
- evidence (toast): Close 20x20, Act 35.5x24; closedByNearTap false.
- evidence (suggestion, styleLine): options 44 tall (355.5x44), hitsItself true; before "" focused open; afterScroll "" focused open; afterTap "Hazy Pale Ale", focused true, open false.
- evidence (toolbar, Description): focused true; html has `data-bold="true"` on the HOPS run.
- evidence (inspectorActions): outline x 186.9 → 71.1 (moved); removed false. Probe artefact: after the X field's focus the sheet sits at scrollTop 620 and Remove layer is at y −123, off-screen, so the tap missed (scratch diagnostic).
- evidence (tabOrder, 40 Tabs): outside 20; kinds layers, toggle, header buttons, New tab, White ink comparison, Ruler settings, Zoom percentage, Layer name, Enabled, Locked, Remove layer, Close inspector, Font, …
- evidence (layout-fresh): preview 369x233, pane 390x695, page 390/390, under44 0, smallest field font 16. layout-selected: preview 369x233, pane 390x315, inspector bottom, page 390/390, under44 0, font 16.
- evidence (desktop 1280x800 mouse): coarse false; resetHidden opacity "0" (pointerEvents auto, hitsItself true), resetHover opacity "1"; rightClick.menu the seven items, selected ["name"], contextmenu 1; menuRename renaming true, renameFocused true; dblRename renaming true, renameFocused true; shiftClick [warning, styleLine, name]; metaClick plus description; altUp moves name one place up; Delete removes name; nudge x 308.4 → 309.6; suggestion "Hazy Pale Ale", focused, closed.
- evidence (scratch diagnostic, not part of the probe, same server and harness): a swipe of −150px in the inspector from bare sheet (195,520) scrolls it 194px; from the on-screen Name field (195,547) 205px, undo 0; from the Size scrub label (23,777) 0px, undo 1. So the sheet scrolls by finger, inputs do not block it, and the scrub label alone takes the drag.
- evidence (run to run, before.json vs before-2.json, every field): identical. Desktop screenshots (Task 3.7 Step 4 script): fresh 0, selected 0, reset-hover 0, menu 21 differing pixels. Noise floor 0, 0, 0, 21.
- decision: longPress.during.menu has the seven items (not empty) → long-press stays the row menu's touch path; Task 4.4 builds no ⋯ (branch D not taken).
- decision: longPress.after.overlay "collapsed" and after.events.click 2 > during 1 → Task 4.4 builds the click guard (branch C).
- decision: rename.opened.renameFocused false (desktop.menuRename true) → Task 4.4 starts the rename once the menu has closed (branch R).
- decision: listScroll.byName.scrolled 0 (under 10) → no stop; Task 4.4 builds the grip (branch G) as planned. Note: longPressDrag.reordered false and listScroll.byName.reordered false both differ from the plan's prediction (no long-press/drag fight was seen: the menu opened and the drag did nothing).
- decision: inspectorScroll.byLabel.scrolled 0 (under 10) → no stop; Task 4.2 sets `touch-action: pan-y` on scrub labels as planned.
- decision: suggestion.afterTap committed ("Hazy Pale Ale"), focused, closed → no changelog bullet for suggestions.
- not measured (needs a real phone): long-press timing and the OS's own long-press callout under a real finger, real touch slop on rows, iOS Safari's click after a long-press.
- delta (Task 4.3, after its review fixes): guide ×, tab ×, toast buttons and the master picker's library ✕ on touch. Measured on bf1d2376 plus the working tree that became the commit `Fix: Only the active tab's close button takes a tap on touch`. `npm run dev -- --port 5192 --strictPort`, then `node .agents/mockups/phone-touch-paths/task43-probe.mjs http://localhost:5192/ <out> after-fix`; the harness is the baseline probe's lines 7–321 on CDP port 9334, followed by Task 4.3 scenarios. Outputs: task43-after-fix.json and task43-after-fix-desktop.json (gitignored). The "hit box" is the span along the centre lines where `document.elementFromPoint` returns the control (0.5px scan), with all four corners checked as hits too.
- evidence (phone 390x844, touch; coarse true): vertical guide × (top ruler) drawn 11.4x11.4, opacity 1, pointer-events auto, ::after 45.4x17.4, hit box 46 wide x 18 tall (y 101.2–119.2; the ruler is y 102–122), past its ends the ruler, above it the tab strip. A tap 20px right of its centre removes the guide (2 → 1). Horizontal guide × (left ruler): hit box 18 wide (x 0.2–18.2, ruler 0–20) x 46 tall. 28px below its centre the point is the ruler strip ("Drag right to create a vertical guide"), and a tap there keeps the guide.
- evidence (phone tabs, two saved tabs): active × 44x44 at opacity 0.4, hit box 44x44, past each side its own chip. Inactive saved × 13x13, opacity 0, pointer-events none, hit box 0. A tap on it switches tabs ([false,true] → [true,false], still 2). Between the active ×'s box (right edge 98.9) and the next tab's title (x 121) lie chip padding and the tablist gap. A tap 2px inside the next tab switches to it. A tap 3px inside the active ×'s right edge closes the tab (2 → 1), with no dialog. Page width 390/390.
- evidence (phone unsaved tab): inactive unsaved control 13x13, • shown (display block), × hidden, pointer-events none, hit box 0. A tap on its • switches to the tab, with no dialog. Once active the control is 44x44, hit box 44x44, showing • and × side by side (both display block). A tap on it opens "Close “Untitled”? … Cancel Discard Save".
- evidence (phone toast, notify.error with an action): action 44x44 (was 35.5x24), its whole box hits the action. Close 20x20 with ::after 44x44; on screen its hit box is 41.5x41.5 (x/y 0–41.5), because 2px of the reach runs off the screen's top-left corner. Taps: toast body keeps it; (10,10) and (40,20) close it; action clicks Act. At (49,49), 7.5px outside the reach, Chrome's touch adjustment redirected the tap to Close. At (55,55) the tap stays on the toast.
- evidence (phone master picker, one library entry): library ✕ 44x44 inside a 236.5x50.5 option row, hit box 44x44.5, the option row on all four sides.
- evidence (desktop 1280x800 mouse; coarse false), unchanged from the baseline: guide × at rest 11.4x11.4, opacity 0, pointer-events none; hovered opacity 1, hit box 11.5x12, no ::after. Inactive tab × 13x13 with ::after 26x26, opacity 0, none; hovered opacity 1, hit box 26x26. Active tab × 13x13, opacity 0.4, hit box 26x26. Inactive unsaved tab control 13x13, hit box 26x26; a click on it opens the close dialog. Toast close 20x20 with no ::after; action 35.5x24. Library ✕ 14.6x14.6.
- not measured (needs a real phone): real finger radius against Chrome's touch adjustment near the toast close and the guide ×; the toast close at the screen corner under a real hand.
- delta (Task 4.7, the finished phase): `npm run dev -- --port 5201 --strictPort` on 3f17a084, then `PROBE_CDP=9351 node .agents/mockups/phone-touch-paths/probe.mjs http://localhost:5201/ .agents/mockups/phone-touch-paths after`. The probe was fixed first: `inspectorScroll.byInput`, `metallic` and `inspectorActions` now scroll their control into view before the finger lands (they aimed off-screen at the baseline), and `suggestion` caps the 2-option list at 60px so the swipe really scrolls it. Desktop gained resetClick, gripsShown, altDown, mouseDrag, scrubName and bgTabClose. The fixed probe also ran against the baseline commit 32684f1f in a scratch worktree (dev server :5202) → before-fixed.json; every scenario the fix did not touch reads exactly as before.json there. Extra readings: `.agents/mockups/phone-touch-paths/t47-probe.mjs` (same harness) → t47.json, t47-bold.json. All gitignored.
- delta (phone 390x844 touch, baseline → after; verdict):
  - longPress: selected during the hold [] → [name]; after the lift overlay collapsed → expanded, click 2 stopped at the row; menu 7 items → 8 (Select first). Changed as intended (click guard; Select).
  - longPressDrag: menu open, reordered false, undo 0 → same (pointercancel 0 → 1). Same.
  - dragReorder (finger on the name, +100px): reordered true, undo 1 → false, undo 0. Changed as intended (the name scrolls on touch; the grip reorders).
  - gripReorder: no grip → reordered true (name two places down), undo 1. Changed as intended.
  - listScroll (844x390): byName scrolled 0 → 76 (all the travel there is), reordered false; byEye 76 → 76. Changed as intended.
  - rename: renameFocused false, overlay collapsed → renameFocused true, overlay expanded, typed name "NameX". Changed as intended.
  - selectMode: no Select → two [name, description] expanded; one [description] expanded; none [] expanded; plain [name] collapsed. Changed as intended.
  - masterRemove: [] → [] (no library entries in a fresh browser; Task 4.3 measured the ✕ at 44x44). Same.
  - inspectorScroll: byLabel 0 → 192, undo 1 → 0, label pointer-events auto → none (touchAction stays "none"; the brief's pan-y was replaced by option C in Task 4.2). byInput corrected before 190 → 197. Changed as intended / same.
  - reset: X and Y resets 20x20, opacity 0, pointer-events none, the tap did nothing (x 1 → 1) → 44x44, opacity 1, hitsItself true, overlaps [], the tap reset X to the master's 4.0633. Changed as intended.
  - fieldPair-390x844: X and Y side by side (124 wide) → stacked, X 284 wide, Y below at 683; reset 44. fieldPair-844x390: 79 wide → 194 wide, stacked; sheet 300/300 both. Changed as intended.
  - guideRemove: × opacity 0, none, tap 12px off kept the guide → opacity 1, ::after 17.4x45.4, the tap removed it (1 → 0). Changed as intended.
  - metallic (corrected before): 44x44, hitsItself true, tap toggles true → false; after the same. Same.
  - tabClose: active × 13x13 (26px ::after) → 44x44; rightOf null → "presentation" (not a tab); the tap 10px right closed the tab both times (2 → 1), no dialog. Changed as intended.
  - toast: Close 20x20 → 20x20 with 44x44 ::after, Act 35.5x24 → 44x44; closedByNearTap false → true. Changed as intended.
  - suggestion (corrected before): the list scrolled 33px → 32px from an option and nothing was committed both times ("", focused, open); the tap committed "Hazy Pale Ale", focused, closed both times. The event log lost the compatibility mousedown (pointerup, mousedown, mouseup → pointerup, click). Same (so no changelog bullet, as Task 4.1 decided).
  - toolbar: focused true, Bold applied → same. Same.
  - inspectorActions (corrected before): X moved 186.9 → 71.1, Remove removed the layer; after the same. Same.
  - tabOrder (40 Tabs, Layers open): outside 20 → 0. Changed as intended (inert).
  - layout-fresh / layout-selected: identical except the Layers overlay 256 → 332 wide (85vw). Changed as intended.
- delta (desktop 1280x800 mouse, corrected before → after): coarse false; resetHidden opacity 0 / resetHover 1, both 19.5x19.5; resetClick X back to 4.0633, reset gone; rightClick the seven items without Select, selected [name]; gripsShown 0 (8 grip elements exist, display none); menuRename and dblRename renaming + focused; shiftClick [warning, styleLine, name]; metaClick + description; altUp name one up, altDown back; Delete removes name; mouseDrag of the row by its name reorders (name two places down); scrubName: the mouse drag on the Size name hits the LABEL and changes Size 15.83 → 30.83; bgTabClose: hover shows the background tab's × (opacity 1), a click closes it (2 → 1), no dialog; nudge 308.4 → 309.6; suggestion committed, focused, closed. Every reading identical before and after; the only DOM difference is the hidden grips.
- delta (desktop screenshots, before vs before-2 = noise floor, then before vs after): fresh 0 / 0, selected 0 / 0, reset-hover 0 / 0, menu 21 / 5. before vs before-fixed: 0, 0, 0, 0.
- done list by finger, Starter master (t47.json, t47-bold.json):

  | Step | 390x844 | 844x390 |
  |---|---|---|
  | Select: tap in Layers | worked: [description], Layers closed, inspector open | worked: same |
  | Select: tap on the label | worked: cleared by a tap away, then [description] | worked (cleared with the inspector's ✕; no bare pasteboard shows) |
  | Edit: double-tap on the label | worked: in-place editor focused, typed Z landed, a tap away finished | worked: same |
  | Edit: in the inspector | worked: field focused, typed Q landed | not in scope |
  | Move on the label | worked: +29.8, +20.3 | worked: +29.8, +19.3 |
  | Resize on the label (corner tick +20) | worked: 37.3 → 57.2 wide | not in scope |
  | Font size by typing 20 | worked: Size 20, outline 21.8 → 25.5 tall | not in scope |
  | Bold from the sheet toolbar | worked: aria-pressed false → true, data-bold on HOPS, field kept focus | not in scope |
  | Uppercase from the pill toolbar (the sheet's toolbar has none) | worked: false → true, pill field kept focus | not in scope |
  | Colour by typing in the Fill field | worked: #F3CD80 → #c0392b (the swatch button is reachable too) | not in scope |
  | Multi-select: Select, tap two more | worked: [name, description, abv], Layers open, header "3 layers" | worked: same |
  | Shared field once, one undo | worked: X typed 0.5; one header Undo disables Undo; Redo gives all three X 0.5 | worked: same |
  | Reorder: grip drag one row | worked: name one place down; header Undo puts it back, Redo again | worked: name one place down |
  | Reorder: Bring Forward from the menu | worked: description one place up | not in scope |
  | Undo and Redo (header) after a move | worked: back to start, then moved again | not in scope |

  Open, save and export are Phase 5 and were not tested.
- tap targets (390x844 and 320x568, touch; visible, not inert, hit at their centre; a control counts as under 44 only if its real hit box, scanned with elementFromPoint along its centre lines, is under 44 either way): Layers open 0; row menu open 0; selected with the inspector at top 0, middle 1, bottom 1; a field with an override 1 (0 at 320x568, the switch is off screen there); multi-selection with Layers open 0, with the inspector 1 (≠ marks 44x44); toast with an action 1. The ones that remain:
  - the inspector switches (Uppercase, Outer stroke; the same class everywhere): drawn 26x14.9, ::after 42 x 42.9, hit box 42.8 x 43.8. UNEXPECTED, from Phase 2 (switch.tsx `touch:after:-inset-x-[9px] -inset-y-[15px]` is placed against the padding box inside the 1px border, as the toast close was before Task 4.3); not fixed here.
  - the toast's Close: 20x20 with a 44x44 ::after, hit box 42x42 on screen because its reach runs off the screen's top-left corner (known since Task 4.3).
  - not in these states, known: the compare divider and guide handles, the ruler corner's 24px, "Remove choice" ✕ about 20px.
- sideways scroll: scrollWidth = clientWidth in every state above, 390/390 and 320/320.
- tablet 1024x768 touch (desktop layout): Layers docked (expanded, no backdrop, 256 wide) and stays open after a row tap; inspector on the right; the long-press menu offers Select first; X and Y resets 44x44, opacity 1, hitting themselves; page 1024/1024; no visible input clipped (with -12.5 and 4800.25 typed into X; the only scrollWidth > clientWidth inputs are Base UI's 1px hidden inputs); tap-target audit 57 controls, 1 under 44 (the Uppercase switch as above).
- unexpected: the switch reach above (Phase 2 defect, 42 x 42.9). Nothing else.
- not built (open): the compare divider and the ruler guide handles stay small on touch; the ruler corner covers the first 24px of each ruler on touch; a second finger's tap while another rests does not select; dragging by the grip does not auto-scroll a long list; "Remove choice" ✕ is still about 20px on touch; in a stacked field the input narrows by 44px when its first reset appears; if a field had focus when Layers opens on a phone layout, focus drops to the page; selection mode has no visible sign beyond the selected rows (announced to screen readers only).
- not measured (needs a real phone): the iOS keyboard appearing when Rename is chosen from the menu; long-press on iOS (the system callout and text selection) and the 500ms timing with a real finger; grip drag with a real finger, and whether a real finger's first move scrolls the list or reaches the grip; that focus is kept in the text editor on WebKit (iPhone and the macOS app), including a suggestion tap with the keyboard up; `inert` with VoiceOver and TalkBack while Layers is open; whether Safari's toolbars change the 85% panel; the reset buttons and ≠ marks under a real finger in both sheets; real finger radius against Chrome's touch adjustment near the toast close and the guide ×; plus the earlier lists in this entry (long-press timing and the OS callout, real touch slop on rows, iOS Safari's click after a long-press) and the phone-gestures entries above.
- release: binary-impacting (src/App.tsx, src/TabsShell.tsx, src/components/LayerInspector.tsx, LayerInspectorControls.tsx, LayerInspectorSections.tsx, LayerList.tsx, MasterPicker.tsx, Rulers.tsx, ScrubField.tsx, TextEditor.tsx, ui/sheet.tsx, ui/sidebar.tsx, src/index.css, src/locales/*, src/usePhoneLayout.ts); six bullets queued under [Unreleased] in 3f17a084 (two Added, four Fixed), one edited; no version bump. `node scripts/check-release.mjs feat/phone-gestures` passes.
- checks at 66e1bbe4 (app code) / 3f17a084 (docs): `npx tsc --noEmit`, `npm run lint`, `npx --yes knip@6.38.0` clean; `npm test` 215 files, 2433 tests passed; docs-site `types:check` and `build` pass.
- delta (final-review fix wave, after the phase's main measurement at 3f17a084): commits 3b832a08 (switch reach and the gap beside it) and 5eac0f14 (every Layers close through closeLayers, the backdrop's mousedown held off, the background tap kept in selection mode, the grip a span, selection mode's end announced, a tap on another tab's chip switches to it); CHANGELOG "Rename opens the name box" no longer claims it is ready to type. Measured on 5eac0f14: `npx vite --port 5191 --strictPort`, then `PROBE_CDP=9351 node .agents/mockups/phone-touch-paths/fixwave-probe.mjs http://localhost:5191/ .agents/mockups/phone-touch-paths fixwave` (baseline probe's harness, lines 7–332, plus the fix-wave scenarios) → fixwave.json, fixwave-seam.json, fixwave-gapclip.json; and `PROBE_ONLY=longPress,longPressDrag,gripReorder,rename,selectMode,tabClose,tabOrder,desktop` on probe.mjs → fixwave-regress.json. All gitignored.
- evidence (switch reach, touch, 390x844 and 1024x768 alike): Uppercase and Outer stroke drawn 26x14.9; ::after now 44 x 44.9 (`-inset-x-[10px] -inset-y-[16px]`, was 42 x 42.9); elementFromPoint scan along the centre lines 44.8 x 45.8 (0.1px steps, was 42.8 x 43.8); a 44x44 box centred on the switch, 23x23 samples, 0 of 529 miss. With Uppercase overridden its reset (44x44) sits 9.8px from the drawn switch (`touch:gap-3`, was gap-1.5 ≈ 4.9): its centre hits the reset; the seam scan every 0.5px across the reset's right edge reads R R R R | S S S S S, the switch starting exactly at the reset's edge (geometric clearance 0.7px: reach from x 342, reset to 341.3), so no overlap. Taps: 0.5px inside the reach edge nearest the reset toggles the switch; the reset's centre resets Uppercase. Outer stroke (Stroke heading, also `touch:gap-3`) the same reach; no reset beside it in this state. Clipping: for every layer, inspector inputs with scrollWidth > clientWidth are the same set with and without `touch:gap-3` (removed in the page and re-read) at both sizes; none added.
- evidence (focus on close, phone): row focused, backdrop tap → collapsed, focus on the Layers toggle (before: BODY, the tap's mousedown moved it); ⌘B → collapsed, focus on the toggle. The toggle is under the open 85vw overlay on a phone, so a finger cannot close by it there (unit-tested only). Desktop ⌘B with focus in a row now also hands focus to the toggle instead of the page (unit test: still collapses, docked, no backdrop).
- evidence (selection mode background, phone): Select on Name, tap Description → [name, description]; a tap below the last row (on the sidebar content) and one on the "Layers" title keep both, Layers open; a row tap then adds Warning (mode still on); emptying the selection ends it and the status reads "Selection finished." (started with "Selecting layers. Tap a layer to add or remove it.").
- evidence (grip): a SPAN, 44x44; a tap on it leaves focus outside it. tabChipTap: two tabs, a tap at the inactive tab's control spot lands on the chip (DIV[presentation]) and switches to it, 2 tabs before and after, no dialog.
- evidence (regression, fixwave-regress.json vs after.json, ignoring timestamps, event counters and scroll): longPress, longPressDrag, gripReorder, rename, selectMode, tabClose, tabOrder and every desktop reading (incl. bgTabClose, suggestion, mouseDrag) identical.
- not measured (WebKit, owed): no WebKit automation here: no Playwright in node_modules, no WebKit under ~/Library/Caches/ms-playwright (Chromium only), and safaridriver 27.2 refuses a session ("You must enable 'Allow remote automation' in the Developer section of Safari Settings"). Nothing was installed. Still owed in Safari or the macOS desktop app, with a mouse at 1280x800: select a text layer, open its text field, click a suggestion → the value commits, the field keeps focus, the list closes; select some text and click Bold → applied, the text selection and focus kept.
- checks at 5eac0f14: `npx tsc --noEmit`, `npm run lint`, `npx --yes knip@6.38.0` clean; `node scripts/check-release.mjs feat/phone-gestures` passes; `npm test` 215 files, 2443 tests passed. Docs-site unchanged (no types:check needed).

## 2026-11-13 phone-files
- finding: [user request] open, save and export on a phone (phone layout plan, Phase 5)
- status: done
- attempted-in: .agents/worktrees/web-app-pages @ feat/phone-files, measured at d81041b8 (baseline), 31e40622 (final, every row unless marked) and c7565c90 (the Layers rows and the done list on phone, after the grip-tap fix)
- delta: baseline. Servers: `npm run dev -- --port 5194 --strictPort`; `npm run build -- --base=/art-files/app/` then `npx vite preview --base=/art-files/app/ --port 5196 --strictPort`. Probe runs: `node .agents/mockups/phone-files/probe.mjs http://localhost:5194/ .agents/mockups/phone-files before`, `node .agents/mockups/phone-files/probe.mjs http://localhost:5196/art-files/app/ .agents/mockups/phone-files before-prod`, `PROBE_ONLY=desktop node .agents/mockups/phone-files/probe.mjs http://localhost:5194/ .agents/mockups/phone-files before-2`. The probe is the plan's Task 5.1 Step 2 script, assembled from phone-touch-paths/probe.mjs lines 1–203 plus CENTRE, SET_FIELD, key and INTO_VIEW; headless Chrome over CDP on 9333. Outputs (json, logs, downloads, fixtures, screenshots) in .agents/mockups/phone-files/ (gitignored).
- the `ios` group proves the fallback code path in Chrome, not iOS Safari's behaviour: the File System Access pickers are deleted before the app loads, so the app takes its hidden-input open and download save, but Chrome's file chooser and download handling stand in for Safari's.
- probe fixes (Step 4; each misfire was traced before fixing, none is recorded as a reading): (1) the copy kept the `spawn` import (the original's header is eight comment lines, not nine); (2) `out` is resolved to an absolute path, because DOM.setFileInputFiles could not read relative fixture paths ("The requested file could not be read"); (3) `edit` aims at #name-content with INTO_VIEW (CENTRE aimed below the fold, so the text never changed and the file saved as label.label); (4) SELECT and STATE.layers use visible rows only, because Open Label opens a second tab and the hidden tab's rows stay in the DOM; (5) STATE.dialog skips the phone inspector, which is itself a role="dialog" sheet; (6) desktop.files opens the master before the label (on a wiped library the label raised "This label was made with a different master" over every menu); (7) after the reload, ios.doneList records "Recover unsaved work?" and then presses Discard so the reopen can run; (8) `menu` waits while a toast covers the ☰ and records `toastWait` (see the unexpected reading below).
- evidence (ios.env, every ios scenario): coarse true, openPicker false, savePicker false.
- evidence (ios.makeLabel): chooser opened, accept ".master"; one download fixture-ale.label, completed, 7470 bytes, PK zip; fixture true.
- evidence (ios.makePhoto): one download photo-12mp.jpg, completed (379498 bytes dev, 367623 prod: random art), JPEG; fixture true.
- evidence (ios.fileMenu): top rows Menu, File, Edit, Layer, View (no Help); File rows New Tab, Open Label…, Close Tab, Save Label, Save Label As…, Open Master…, Save Master… (disabled), Save Master As…, Export; no Open Recent, no Check for Updates, no About; Export rows Export PDF, Export PDF As…, Export PSD, Export PSD As…; every row 44 tall. Save Label is enabled in a fresh tab (predicted disabled): `dirty` starts true by design in App.tsx (an Untitled tab holds no file), so the prediction was wrong, not the app.
- evidence (ios.openMaster): chooser opened, accept ".master"; after master "Lolev", 17 layers, library ["labellab.master:lolev"]; idbMasters 2 (predicted 1).
- evidence (ios.openMasterWrong, dark.png): accept ".master"; toast "Could not open master: Not a .master file: missing master.json"; master "Starter", tabs ["Untitled"].
- evidence (ios.openLabelWrong, lolev.master): accept ".label"; toast "Could not open lolev.master: Not a .label file: missing label.json/config.json" (names the file; predicted "Could not open label: …"); tabs ["Untitled"].
- evidence (ios.openCancel): chooser opened, accept ".label"; after equals before (no toast, one tab).
- evidence (ios.missingMaster): dialog "This label was made with a different master … Master “lolev” (remembered at lolev.master, which was not read) isn’t in your library …"; after Locate .master…, toast "Could not open master: this browser has no file picker. Use File → Open Master… first."
- evidence (ios.doneList): openMaster/openLabel opened with ".master"/".label"; afterOpen master "Lolev", tabs ["Untitled", "Fixture Ale"] (the label opens in a second tab), x "1", text "FIXTURE ALE" (innerText of a field drawn uppercase; stored "Fixture Ale"); saveLabel1 one download probe-ale.label 7470 bytes, completed, rowAfter.disabled true; saveMaster dialog "Save Master … Promote all 2 overrides … Added to the master …", download lolev.master 9254 bytes (PK; master.json carries the added layer); saveLabel2 Save Label enabled (the added layer made the tab dirty), a second download offered as probe-ale.label again, completed (no "(1)": under CDP's download behaviour "allow" Chrome overwrote the first file on disk; Safari's own naming is not measured); exportPdf probe-ale.pdf 304458 bytes, %PDF; exportPsd probe-ale.psd 2978985 bytes, 8BPS; busyWhileBuilding false for both (the build had finished before the ☰ could be reopened: not a measurement of the busy state); failed []; reload: library lolev, idbMasters 2, a beforeunload dialog, then "Recover unsaved work? … unsaved changes in 1 tab: label.label" (the Untitled tab that Open Master changed); reopen opened, accept ".label"; reopened tabs ["Probe Ale"], master "Lolev", x "1.25", text "PROBE ALE", 18 layers incl. the added one; roundTrip.equal true. probe-ale.label holds label.json (masterId lolev, name text "Probe Ale", overrides name.x 90 pt) and the logo SVG.
- evidence (ios.exportPair, twoFilePdfExport on, master only): two completed downloads label.pdf 72586 and label-mask.pdf 72698 (both %PDF), 2.2s; toast "Saved label.pdf, label-mask.pdf", no buttons. No Chrome multiple-downloads block.
- evidence (ios.wells): every chooser opened. Texture accept "image/png,.png,image/jpeg,.jpg,.jpeg,image/webp,.webp"; Metallic mask "image/png,.png,image/webp,.webp"; Image "image/svg+xml,.svg,image/png,.png,image/jpeg,.jpg,.jpeg". Browse 50x44 everywhere. After: background dark.png, mask dark.png, logo logo2025.svg, background photo-12mp.jpg (4032x3024) shown; mask photo-12mp.jpg refused, alert "Choose .png or .webp for Metallic mask.", well keeps dark.png. Each `ms` about 2670, which is the probe's fixed 2.5s wait plus the tap: the 12MP load fits inside it, its own time is not measured.
- evidence (android.doneList): env openPicker true, savePicker true; picks[0] open {types: [{description "Label master", accept {"application/zip": [".master"]}}]}, picks[1] the same for ".label" ("Label"); saves: fixture.label 7470 → 7470 (modified changed) → 7474 bytes, no save pick for either Save Label; one save pick suggestedName "probe-ale-two.pdf" (PDF file type), the file in OPFS 314682 bytes; toast "Saved probe-ale-two.pdf"; downloads [].
- evidence (android.cancel): one open pick (types ".label"); after equals before.
- evidence (desktop.files, 1280x800 mouse): coarse false; Save rewrote fixture.label (modified changed, no pick); Save As pick suggestedName "fixture-ale.label", the stub's fixture-ale.label written; Save Master rewrote lolev.master through its opened handle (9218 → 9255 bytes, no pick); save picks fixture-ale.pdf and fixture-ale.psd, both in opfsAfter (309915 and 2994500 bytes); toast "Saved fixture-ale.psd", no buttons (no Show in Finder); dropLabel tabs ["Untitled", "Fixture Ale"] → ["Untitled", "Fixture Ale", "Fixture Ale"] (a new tab); dropTexture file "dark.png", Browse 50x20; failed []. before-2's desktop readings equal before's.
- evidence (before-prod vs before, every reading but timings, OPFS timestamps and random ids): equal, except the random photo's size and lolev.master 9255 vs 9254 bytes (master.json differs only in the added layer's random id). failed [] in ios.doneList and desktop.files on both servers.
- evidence (desktop screenshots, Task 3.7 Step 4 script): before vs before-2 fresh 0, well 8 differing pixels. Noise floor 0 and 8.
- unexpected (phone 390x844, both servers): the "Saved …" toast sits at [16, 16, 351x54], over the ☰ at (85.5, 28.5), from about 2s to 6s after an export or a master save; a tap on ☰ in that time lands on the toast (LI in the toaster) and the menu does not open. Measured with a scratch copy of the probe (elementFromPoint every 500ms after Export PDF), and the probe's toastWait 4048ms before the second Save Label. Toasts sit top-centre under 768px wide (sonner.tsx). No task in this phase covers it; it joins the checkpoint's questions.
- decision: Open Master (fallback): works. ios.openMaster chooser opened, master "Lolev", library has lolev → Task 5.2 as planned.
- decision: Open Label (fallback): works. ios.doneList.openLabel opened; afterOpen text "Fixture Ale" (shown "FIXTURE ALE"), x "1" → Task 5.2 as planned.
- decision: Wrong file: works. ios.openMasterWrong toast "Could not open master: Not a .master file: missing master.json"; ios.openLabelWrong toast "Could not open lolev.master: Not a .label file: missing label.json/config.json"; master and tabs unchanged → Task 5.2's Review Focus 1 test pins it, with the label toast's real wording (it names the file).
- decision: Cancel: works. ios.openCancel and android.cancel after equals before → Task 5.2's Review Focus 2 tests pin it.
- decision: Open Recent: works. ios.fileMenu.file.rows has no "Open Recent" → nothing.
- decision: ☰ → File rows: works. ios.fileMenu rows as listed, no desktop-only row → Task 5.5 documents them.
- decision: Library across a reload: works. ios.doneList.reload library lolev, idbMasters 2; reopened.master "Lolev" → nothing.
- decision: Save Label, first: works. ios.doneList.saveLabel1 one download probe-ale.label, completed; rowAfter.disabled true → Task 5.3 pins it (Review Focus 3).
- decision: Save Label, again: works. ios.doneList.saveLabel2 a second completed download of probe-ale.label → Task 5.3 pins it.
- decision: Save Master: works. ios.doneList.saveMaster review dialog, then one lolev.master download → nothing.
- decision: Export PDF / PSD: works. ios.doneList.exportPdf probe-ale.pdf and exportPsd probe-ale.psd completed (%PDF, 8BPS); no Show in Finder on any export toast. busyWhileBuilding read false, which is not a reading of the busy state (the build ended before the ☰ reopened) → Task 5.3 pins Review Focus 4; branch E not taken.
- decision: Pair: works. ios.exportPair two completed downloads, label.pdf and label-mask.pdf → nothing.
- decision: Round trip: works. ios.doneList.roundTrip.equal true → nothing.
- decision: Wells: works. ios.wells every chooser opened with a MIME accept, Browse 44 tall, file shown, the 12MP photo loaded → Task 5.4 pins it; branch B not taken.
- decision: Locate…: as predicted. ios.missingMaster the "no file picker" toast → recorded.
- decision: Android open: works. android.doneList.picks open picks carry `types` → Task 5.2 drops `types` on touch, as planned.
- decision: Android save: works. android.doneList.saves fixture.label rewritten, no save pick → nothing.
- decision: Desktop: works. desktop.files as Step 3 → the Task 5.5 comparison baseline.
- decision: Sub-path: works. before-prod equals before; failed [] → nothing.
- not measured (needs a real iPhone): iOS Safari's own file chooser (Files app vs Photos, what `accept` filters there), where its downloads land and how it names a repeat download, whether a second download right after the first is blocked, and the busy state of the Export rows while a build runs.
- delta (Task 5.5, final, at 31e40622 = Phase 5 plus "Fix: Refuse an oversized file before reading it" and "Fix: An open menu shows above a toast on a phone"): `npm run build -- --base=/art-files/app/`, `npx vite preview --base=/art-files/app/ --port 5196 --strictPort`, `npm run dev -- --port 5194 --strictPort`; CDP 9352/9353. Runs: `node .agents/mockups/phone-files/probe.mjs http://localhost:5196/art-files/app/ .agents/mockups/phone-files final-prod` and the same on http://localhost:5194/ → final; `.agents/mockups/phone-files/done.mjs` (the whole done list: probe.mjs's harness lines 11–505, with every in-page `document.querySelector` taking the visible instance, because with two tabs the hidden tab's header, sidebar and pane come first; a menu row below a sideways screen is swiped into view by finger; Layers closes by a tap on its backdrop, since at 390 wide the open panel covers the header's Layers button) → done-prod, done-prod-2, done-prod-3; `toastmenu.mjs` → toastmenu-prod; `griptap.mjs` → printed. Runs taken earlier (labels final/try1–try5/toastmenu-fix) are discarded: another agent stopped the 5194 dev server mid-run and the tree held uncommitted edits. probe.mjs also carries another agent's `ios.oversized` scenario; it read "no movie.mov" (its fixture was deleted), so done.oversize stands in for it. All outputs gitignored.
- evidence (probe, before → final; final-prod equals final on dev except random layer ids and lolev.master 9257 vs 9254 bytes):
  - ios.makeLabel, ios.openMaster, ios.openMasterWrong, ios.openLabelWrong, ios.openCancel, ios.missingMaster, ios.doneList openMaster/openLabel/reopen: chooser accept ".master"/".label" → null (no accept on touch). Changed as intended (Task 5.2). Every result reading otherwise the same: Lolev opened, idbMasters 2; the same two refusal toasts with document and tabs unchanged; cancel leaves state equal; Locate… toast "Could not open master: this browser has no file picker. Use File → Open Master… first."
  - ios.openCancel.again (new in 5.2): a second Open after the cancel opens the chooser. Not stuck.
  - ios.doneList: saveLabel1 probe-ale.label 7470 B, rowAfter disabled; saveLabel2 a second probe-ale.label; saveMaster lolev.master; exportPdf probe-ale.pdf 304458 B; exportPsd probe-ale.psd 2978985 B; roundTrip.equal true (x 1.25, text "PROBE ALE", 18 layers) → same. saveLabel2.menu.toastWait 4044 ms → none: the ☰ opened straight after Save Master. Changed as intended (toast offset fix). The export states now still show their Saved toast when read (the wait no longer outlived it).
  - ios.exportPair label.pdf 72586 + label-mask.pdf 72698, ios.wells (every chooser opened with its MIME accept, Browse 50x44, 12MP photo into Texture, mask refuses the JPEG) → same.
  - android.doneList / android.cancel: open picks `types` [.master]/[.label] → `{}`. Changed as intended (5.2). Saves rewrite fixture.label 7470 → 7470 → 7474 B, no save pick for Save Label, PDF save pick probe-ale-two.pdf, downloads [] → same.
  - desktop.fallbackAccept (new in 5.2; mouse, no picker): Open Label ".label", Open Master ".master" (coarse false). desktop.files: picks keep `types`; Save rewrites through the handle; Save As suggests fixture-ale.label; Save Master rewrites lolev.master (9257 B); PDF 309915 and PSD 2994500 B through save picks; toast "Saved fixture-ale.psd" with no buttons; dropped .label opens a new tab; dropped PNG lands in Texture (Browse 50x20); failed [] → same.
  - pixel compare (Task 3.7 Step 4 script): before vs before-2 fresh 0, well 8 (noise floor); before-prod vs final-prod fresh 0, well 8. At the floor.
- evidence (done list, prod build at /art-files/app/, by finger, pickers deleted, 390x844, one session; at c7565c90 → done-prod-c756, which reads the same as done-prod, done-prod-2 and done-prod-3 at 31e40622 for steps 1–11):
  | step | reading | result |
  |---|---|---|
  | 1 open master | chooser accept null; master Lolev, 17 layers | worked |
  | 2 select | Layers row → [name]; tap on the label at (48,197) → [description] | worked |
  | 3 edit text | double-tap opened the in-place editor ("HOPS..."); typed; a tap off the label ended it; content "Probe description" | worked |
  | 4 move + resize | drag: X 0.3983 → 1.059, Y 0.7949 → 1.2399; corner tick drag: Wrap width "" → 1.5593 | worked |
  | 5 style | Size typed 9 → 11; Uppercase switch false → true | worked |
  | 6 multi-select | long-press styleLine → menu Select, Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master, Remove; Select, tap abv, volume → 3 selected; backdrop tap closes Layers, selection kept, inspector header "3 layers"; X typed once 0.5 → styleLine, abv, volume all 0.5 | worked |
  | 7 reorder | grip drag: description index 12 → 14 | worked |
  | 8 undo + redo | header Undo → order as before the drag; Redo → as after | worked |
  | 9 Save Label | download label.label 7538 B, PK zip | worked |
  | 10 Save Master | Add Text Layer, review dialog, download lolev.master 9249 B, PK | worked |
  | 11 export | label.pdf 280289 B %PDF (4.1s); label.psd 2961487 B 8BPS (4.1s); ☰ → File opened straight after each | worked |
  | 12 round trip | reload ("Recover unsaved work?" → Discard), open the downloaded master and label: layers and order equal (18 with the master's added layer, which the label now shows as it should), description text, X/Y, Wrap width, Size 11, Uppercase, and the three X 0.5 equal | worked at c7565c90 (at 31e40622 the probe's first re-select of name after the reorder read nothing: the grip defect below) |
- evidence (done list, repeated steps 1, 9, 11, 12, plus one edit of Name's X and text; at 31e40622, done-prod-2 and done-prod; neither touches a row after a grip drag):
  | setup | 1 open master | 9 Save Label | 11 export | 12 round trip |
  |---|---|---|---|---|
  | 844x390, no picker | worked (accept null) | worked: probe-ale.label 7470 B | worked: probe-ale.pdf 303825 B %PDF, probe-ale.psd 2969637 B 8BPS; Export sat at y=405 below the 390 screen, the File menu scrolls (425 in 380, overflow auto) and a finger swipe brought it up | worked: no differences |
  | 390x844, stub pickers | worked (open pick `{}`) | worked: save pick probe-ale.label (types .label), file 7470 B, no download | worked: probe-ale.pdf 303825 B, probe-ale.psd 2969637 B, both %PDF/8BPS | worked: no differences |
- evidence (throughout): preview pane 695 tall with nothing open, 315 with the inspector open (bottom, 380 tall) at 390x844; 241 with the inspector at the right (390 tall) at 844x390. Page scroll width equals client width in every state (390/390, 844/844). Controls under 44px: only the Uppercase switch, 26x15 drawn with a 44px reach (::after), in the style and multi-select inspector states; nothing else in any state passed.
- evidence (oversized file, controller's scenario, prod, 390x844, no picker): a 300 MiB oversize.label for Open Label → toast "Could not open label: Archive is too large: "oversize.label" exceeds the 128 MiB file or 256 MiB total limit."; a 300 MiB oversize.master for Open Master → "Could not open master: Archive is too large: "oversize.master" exceeds …"; layers, master, tabs and library unchanged both times.
- evidence (toast and menu, toastmenu-prod): with a "Saved lolev.master" toast at [16,76,351|288,74] (390x844 | 320x568), ☰ opens and File (144,84) and Edit (144,128) hit their rows; File's submenu rows hit themselves, New Tab and Open Label… under the toast included (Save Master… is disabled right after a save and hits its plain row); a tap on Open Label… under the toast opened the chooser. With no menu, an error toast's 20x20 Close (46 reach) hits the toast button and dismisses it. Before the menu fix (measured at 48f2df1f): File and Edit hit the toaster and a tap on File closed the menu.
- evidence (desktop toasts, 1280x800): bottom-centre, centred over the preview pane: centre x 618 = pane centre with a layer selected (inspector open, pane 256–980), 768 = pane centre with none (pane 256–1280). That is the 440 vs 590 left edge seen in the fix check. Desktop offsets are unchanged (toaster test: 24px/16px).
- unexpected (fixed in c7565c90): at 31e40622, after a grip reorder in Layers the next finger tap on a row was ignored (Layers stayed open, nothing selected) and the tap after worked; it survived closing and reopening Layers between the drag and the tap; control without a drag selected and closed on the first tap. Prod build, 390x844, griptap.mjs. At c7565c90: the first tap after a grip drag selects name and closes Layers, with and without the backdrop close and reopen in between, and the control is the same; desktop 1280x800, a mouse drag by the name row reorders it (index 9 → 11) and selects nothing on release (selected [] before and after), and a plain click on another row then selects it.
- unexpected (fixed in 31e40622): with the toast offset (e9c12812) a toast covered the ☰ menu's File and Edit rows; see toast and menu above.
- known limits: at 320x568 a toast overlaps the in-place editor's toolbar by about 28px while it shows; Locate… in the missing-master dialog needs a file picker and shows its message instead; the art + mask pair is two downloads in a row, which a browser may prompt for; a download counts as a save although the app cannot know it finished; Safari may clear a site's storage after 7 days without a visit, which empties the master library and recovery copies (offline install would fix it; a non-goal).
- release: binary-impacting (src/App.tsx, src/TabsShell.tsx, src/components/LayerList.tsx, src/components/ui/dropdown-menu.tsx, src/components/ui/sonner.tsx, src/files.ts, src/index.css, src/labelfile.ts, src/usePhoneLayout.ts); bullets under [Unreleased]: the Fixed bullet "Open Label and Open Master on a phone or tablet" (31e40622 extended it with the oversized-file refusal) and the "Label Lab fits a phone" Added bullet (notifications below the header's buttons; 31e40622 reworded it for the menu over a toast); no version bump. `node scripts/check-release.mjs feat/phone-touch-paths` passes.
- not measured (needs a real phone), this phase:
  - iOS Safari: the file chooser with no `accept` (does it list `.label` and `.master` from Files and iCloud Drive, and can they be picked); whether Open… opens the chooser at all (the input is clicked one `await` after the tap); where Safari puts each download, what it names it (does a `.label` gain `.zip`), how it names a repeat download, and whether it asks first; whether a download that starts after a long PDF or PSD build (outside the tap's user activation) is allowed; memory for a full-size PDF and PSD export, and whether a tab backgrounded mid-export is killed; the round trip from the Files app; a HEIC photo in Texture; a very large photo's memory; the master library after a reload, in a private tab (storage refused) and after seven days away; Locate… (expected: the no-file-picker message); the pair's second download.
  - Android Chrome: whether the File System Access pickers are present on the test phone; whether `.label` and `.master` show in its open picker with no `types`; whether Save Label rewrites the opened file; the save picker's file names; a download after a long export build (user activation), and export memory.
## 2026-11-12 multi-layer-edit
- finding: [UX/med] src/App.tsx, src/components/LayerInspector.tsx — with several layers selected the inspector changed only the last-picked layer ("Editing Brand only (3 selected)"), while drag, nudge, reorder and Delete acted on all of them; user request 2026-11-12
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/multi-edit @ feat/multi-layer-edit, from origin/main 8f245105
- delta: user chose "only shared controls" and "same value for all" for X/Y. src/model/multiEdit.ts holds the rule (sharedPatch): a patch reaches every selected layer that has the control it came from; kind settings reach same-kind layers; name and binding never fan out. App sends inspector changes, label-override resets and Layers-row power/lock through it as one patchLayers edit. In a multi-selection LayerInspector heads the sheet with the count, hides content, binding rows and template settings, shows the kind section only for a same-kind selection, and puts a mixed mark (isMixed) in the badge slot that sets the shown value on all. The sheet passes over page art while another layer is selected. Horizontal guide icons now match Vertical guide's arrows (user request, same session). A variant-source reset still clears one layer, because it rewrites the master.
- evidence: tests/multi-edit.test.ts (13), four tests in tests/layerinspector-dom.test.tsx and one in tests/app-v3-dom.test.tsx were red before their code; the app test was also confirmed red with the fan-out disabled. Driven in the Vite dev build in Chrome: match mark, header lock on two layers, one undo step each. Not driven in the Tauri desktop app.
- release: binary-impacting; bullets queued under Unreleased, no version bump.
## 2026-11-12 quiet-layers
- finding: [UX/med] src/components/LayerList.tsx, LayerInspector*.tsx — audit at the user's request: three look-alike 6px dots on a row (label change, variant change, invalid); a fill value counted as "changed"; a 24px reset slot beside every field; an always-on Changed filter; a 32px trash column empty on unselected rows and repeated on every selected one; eye in the list but power in the sheet for one setting; a right-click menu that repeated Lock and Remove and lacked Hide and reorder; right-click not selecting the row
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/quiet-layers @ feat/quiet-layers, stacked on feat/multi-layer-edit (#773)
- delta: user's framing (2026-11-12): the app is for making labels, so "changed from the master" gets no standing UI. Chosen from mockups: "nothing at rest" and "eye only, full menu". LayerList drops the changed ring, the variant dot and the Changed filter; rows are name, lock-when-locked, eye; the trash column is gone. The row menu selects the row and lists Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master, Remove. LayerRow.changed became LayerRow.overridden (a label design override on a layer the master defines; not a fill value, not a label-only layer), which enables Reset to Master. The inspector header shows Eye/EyeOff and gains Remove. Badge draws an Undo2 reset that shows while its `group/reset` row is hovered or focused; BadgeSlot reserves width only beside a compact (FieldPair) input. Reverses the 2026-10-28 fixed-layer-control-columns choice with the user's agreement.
- evidence: tests rewritten red-first in tests/layerlist-dom.test.tsx, tests/layerinspector-dom.test.tsx, tests/model-rows.test.ts and tests/app-v3-dom.test.tsx. Driven in the Vite dev build in Chrome at 1280x900: clean rows, lock-only-when-locked, the row menu on one line, right-click selecting the row, header eye/lock/trash, reset revealed on focus. Not driven in the Tauri desktop app.
- release: binary-impacting; bullets queued under Unreleased, no version bump.

## 2026-11-19 recovery-committed-art
- finding: [race/high] src/recovery.ts:87-99 — two snapshots issued before the first settled could record the second label as recoverable with the wrong artwork: `heldArt` advertised a replacement before its transaction committed.
- status: done
- attempts: 1/3
- observed-at: e8955e98
- attempted-in: main working tree based on e8955e98 (audited checkout)
- delta: The existing FIFO now owns art comparison, packing, write acknowledgement and invalidation on drop. Only successfully committed art is reused. No IndexedDB schema, archived bytes, save/export behavior or UI changes. `docs/state-machines.md` maps 39 related workflow groups to owners, transition guards and test suites.
- evidence: Regression red before the fix: newest label restored `art.png` bytes [1,2,3] instead of `replacement.png` bytes [4,5] after the preceding store write was refused. Fixed tree: 52/52 tests in `recovery`, `recovery-open-dom`, `recovery-dialog-dom`, `close-review-sweep-dom`; `npm run build` and `node scripts/check-release.mjs e8955e98` passed. Map's Markdown destinations and table test names resolve.
- evidence: Production web build in Orca's browser, isolated origin: loaded 32x32.png, replaced it with 64x64.png, named the label “Recovery proof”, reloaded, chose Restore, observed the unsaved named tab and 64x64.png in its texture well. Failed storage write was injected in the regression test, not in the browser. Native desktop not exercised.
- release: binary-impacting; recovery correction queued under Unreleased, no version bump. Recommend including promptly in a patch because it prevents recovering mismatched artwork.

## 2026-11-23 add-layer-to-label
- finding: [data-loss/high] src/App.tsx onAddLayer — Add layer wrote the new layer into master.layers, but ⌘S writes only the .label. Reopening resolved the label against the on-disk master: "Label overrides unknown layer "text-8fb192"; skipped." and "1 value benched". User report, compass-jellyfish.label.
- status: done
- attempts: 1/3
- observed-at: 90eed8e4
- attempted-in: .agents/worktrees/layer-issues @ energee/layer-issues
- delta: new editLayers.addLabelLayer puts the default layer in label.overrides (a label-only layer, #264). onAddLayer uses it on the base version; a switched-to variant still gets addLayer. Tests that used Add layer as their "master edit" now delete the Volume master layer instead.
- evidence: red: tests/model-edit.test.ts addLabelLayer ("addLabelLayer is not a function"). green: that, plus app-v3-dom "Add layer is a label edit that the label save keeps". tsc and lint clean. All UI suites pass when run alone; under full parallel load they time out at random. generate-cli and golden-diff fail only because this worktree lacks node_modules/.bin/tsx.
- resolved: Whole-layer promotion and cross-document clipboard implemented under 2026-12-23 Production readiness below.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.
## 2026-12-10 quiet-canvas
- finding: [UX/med] src/components/Rulers.tsx guideLine, src/components/PreviewCompare.tsx divider grip — margin and centre guides crossed the grey pasteboard around the label; the white-ink divider's 6px grip was nearly invisible at split 0 (plan docs/plans/ux-round-2026-12-10.md, Tasks 2 and 3, branch docs/ux-round-2026-12-10)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/ux-quiet-canvas @ ux/quiet-canvas, from origin/main 90eed8e4 (PR #832)
- delta: guideLine takes span "page" | "pane"; margin and centre lines end at the bleed page (xOf(0)..xOf(PAGE.w), yOf(0)..yOf(PAGE.h)); manual and dragged guides keep the pane run. Divider grip is an h-10 w-3 pill with lucide ChevronsLeftRight; the separator has title "White ink comparison" (existing string, no new locale key).
- evidence: new cases in tests/rulers-dom.test.tsx and tests/preview-pointercancel-dom.test.tsx red before the code, green after. npm test 2548/2548, tsc, lint, knip, check-release origin/main clean at the commit. Driven in the Vite dev build in Chrome at 1440x900: locked guides span the 900x568 page rect exactly; grip renders 9.75x32.5 px at the label's left edge. CI audit job fails on new RustSec advisories in an unchanged Cargo.lock (inherited; sibling branches fail the same). Not driven in the Tauri desktop app.
- delta (follow-up, coordinator review of the screenshot): the grip was pale on a white label (bg-foreground follows the dark app theme) and the dashed centre guide crossed it. Grip is now a fixed bg-neutral-900 pill with a white border and glyph, h-10 w-4, icon size-3. A guide crossing it was then cut out (Rulers measured the grip and clipped the guides with a hole), but the coordinator dropped that: once the pill is solid dark a guide crossing it doesn't matter, and the hole cost a DOM measure, a required split prop, a re-measure per split change and a clip path. Rulers is back to the commit-2 shape. The sheet's zoom layer is transformed, so a z-index can't lift the grip above the Rulers overlay; drawing the margin and centre guides inside the sheet is the alternative if it ever matters.
- evidence (follow-up): the tightened grip-class case in tests/preview-pointercancel-dom.test.tsx red first, green after. Chrome 1440x900: grip reads on the white label and on inverted (black) art. After dropping the cut-out: rulers-dom + preview-* green, tsc, lint, knip, check-release clean.
- release: binary-impacting; one bullet queued under Unreleased › Changed, no version bump. Cosmetic only: hold for a batch.

## 2026-12-12 quit-export-777-765
- finding: [data-loss/med] #777 src/TabsShell.tsx readyToExit — the unsaved sweep ran once before the export wait, so an edit made during the wait was closed without a Save prompt. [race/low] #765 — exit read exports from tab meta, so closing the exporting tab let a held quit go on mid-write.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/fix-quit-export @ fix/quit-export-777-765, from origin/main d76891ef
- delta: new src/exportsRunning.ts holds the app-wide running count and failure count; useExport counts each run in and out (try/finally), and TabsShell reads it for anyExporting, the close handler and exportsFinished. Tab meta loses exporting and exportFailures. readyToExit sweeps, returns at once when no export runs, otherwise waits and sweeps again; it commits a focused field's draft first, so a draft typed during the wait counts. The issue's "repeat while anything is unsaved" loop was not used: it re-prompted forever after Discard All (issue comment). Decision taken: Discard All before a wait asks once more after it; a second Discard All quits.
- evidence: the #777 and #765 cases in tests/tabs-exit-export-dom.test.tsx were red on main (destroyed 1, expected 0) and green after; draft-during-wait case in tests/tabs-close-draft-dom.test.tsx red then green; new Discard All + wait case in tests/close-review-sweep-dom.test.tsx; use-export-dom failure-count case moved to the module, plus a case that an unmounted editor's export stays counted. 9 related files, tsc, lint, knip 6.38.0, check-release (exit 0) clean; CI green on the first push. Not driven in the Tauri app.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.
## 2026-12-12 perf-3d-reentry-733-735
- finding: [perf/low] #733 src/components/CanView.tsx — each 2D to 3D entry rebuilt the label textures from scratch: `lastTextures` was a per-mount ref, and App mounts CanView only outside 2D view. #735 src/logo.ts — parseLogo cache unbounded
- status: done
- attempts: 1/3
- observed-at: d76891ef
- attempted-in: .agents/worktrees/perf-3d-svg @ perf/3d-svg-733-735
- delta: #733 safe part: a module-level one-slot `lastBuilt` (inputs + LabelTextures) in CanView. A re-entry with the same `source`, `layers` and `bleedIn` objects applies the cached textures at once: no 150ms debounce, plan, plate draw, mask readback or worker pass. Cost: one label's art and mask canvases plus mask pixels stay held while in 2D view. #735: no code; #762 already bounded it (32 SVGs x 4 sizes, `src/lib/lru.ts`).
- open: #733 GPU side remains: each entry still creates a WebGL context, links the programs and uploads the textures, geometry and environment again. Only a kept-alive renderer removes that, which delays #125's `forceContextLoss` and needs CanScene to re-attach to a new container; not attempted.
- evidence: tests/canview-reentry-dom.test.tsx red first (drawPlates 2 calls across two entries), green after (1). CanView/CanScene/logo suites green, tsc, lint, knip@6.38.0 clean.
- release: binary-impacting; one Changed bullet queued under Unreleased, no version bump. Hold for a batch.
## 2026-12-12 tab-switch-724
- finding: [perf/med] src/useRenderSource.ts, src/tabs.ts — #762 kept only the last tab shown (TabsState.previous); any other hidden tab decoded again and showed "rendering label…" on activation, and even the kept tab re-ran assembly (font load + plan) on return (#724)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/perf-tab-switch-724 @ perf/tab-switch-724, from origin/main d76891ef
- delta: TabsState.previous became `recent` (hidden tabs shown most recently, newest first, capped at KEPT_SOURCES = 2; closeTab drops the closed and the incoming id). useRenderSource records the asset inputs a committed generation came from and skips assembly when a held tab comes forward with the same inputs. The hidden-tab canvasRender null gate in App.tsx (ends in-place edit sessions) is unchanged.
- evidence: red first: tabs.test.ts "recent holds the last two hidden tabs shown" and "closing a tab frees its recent slot"; render-source-dom "a kept tab coming back with unchanged inputs doesn't assemble again" (loadLabelFaces 2 calls, expected 1). Green after, plus the guard "inputs changed while hidden assembles at once". tsc, eslint on touched files clean; render-source, tabs*, tabsshell-drop, tabstrip-a11y, app-v3, preview-pointercancel: 14 files, 117 tests. Full suite not run. Not driven in the app; no memory figures measured.
- release: binary-impacting; Changed bullet queued under Unreleased, no version bump.
## 2026-12-16 layer-dot-oval
- finding: [visual/low] src/components/LayerList.tsx:345 — the invalid-row dot was `size-1.5`, which on the 13px root is 4.875 CSS px = 9.75 device px at 2x, so each axis snapped to 9 or 10 device px on its own and the dot drew as an oval
- status: done
- attempts: 1/3
- observed-at: 2439fce3
- attempted-in: .agents/worktrees/hamlet @ energee/fix-dot-indicator-symmetry
- delta: `size-1.5` → `size-[5px]` (same visual size, a whole number of device px at 1x and 2x). User's screenshot: 9 wide x 10 tall. Chrome at 2x before: 9x9 unshifted, 9x10 with the row shifted 0.125px. After: 10x10 at four sub-pixel phases on both axes (0, 0.125, 0.25, 0.375px).
- evidence: tests/layerlist-dom.test.tsx and tests/app-ux-commands-dom.test.tsx green, tsc, lint, check-release against origin/main clean. Captured in Chrome only; not re-measured in the Tauri app's WebKit.
- open: 5px is whole at 1x and 2x only; at 125% or 150% scaling it is 6.25 or 7.5 device px and can snap unevenly again (4px is whole at every quarter step, about a fifth smaller; user's call). The `size-3` spinners (App.tsx, DesktopUpdater.tsx, CanView.tsx) are also 9.75px; left alone, a spinning ring hides it.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.
## 2026-12-12 render-export
- finding: [feature] src/render/plates.ts renderLabelPlates, build:render (vite.render.config.ts) — the site (lolev.beer) renders a beer's label texture, metallic map, beer image and menu sprite from a .label with no PDF; it needs Label Lab's plate drawing as one browser bundle (PR #850, site plan docs/superpowers/plans/2026-12-12-label-render.md)
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/render-export @ feat/render-export, from origin/main 2439fce3
- delta: fontCatalog.ts holds the font ids, face weights and CSS names free of fonts.ts's ?url imports. render/plates.ts draws the art and white-ink mask plates from a .label against a chosen .master (v3 only; v1/v2 labels and v3 labels with legacy collab folders are refused with "Open and save this label in Label Lab first"). The mask plate is always drawn: with no mask art it floods white ink and knocks metallic elements back out, as Label Lab prints. build:render writes dist-render/label-render.js (122 KB, 37 KB gz) and copies label-render.d.ts beside it; tests/render-bundle.test.ts type-checks the .d.ts against plates.ts.
- evidence: tests/render-plates.test.ts "with no mask art floods the mask plate…" red on 9a4f6b4c (mask null), green after. npm test 2599/2599, tsc, lint, knip@6.38.0, check-release origin/main clean. Site parity run (headless Chromium, Amethyst label vs the PDF route): base 0.47% px >8, metalness 0.06%. Not driven in the Tauri app (no app change).
- release: binary-impacting; Unreleased bullet "No visible change to labels…" queued, no version bump.

### Editor and output bug audit — fixed on fix/editor-output-audit
- scope: file opens and saves, master promotions, editor selection and focus, validation, raster tints, PSD spacing and headless image handling. Kept main's export shutdown behavior (#845). Low-impact findings filed separately as #847, #848 and #849.
- evidence: reconciled against 2439fce32f. Build, lint and release metadata passed. Targeted Vitest: 892 of 893 passed across 43 files, including serial reruns after timeouts. #767 still failed in isolation (`mine.png` plus an unnamed decode). Orca: Escape restored zoom from 175 to 100; Settings retained focus through a PSD resolution edit. No native desktop run.
- release: binary-impacting; Fixed bullets queued under Unreleased, no version bump.

## 2026-12-16 open-master-art-767
- finding: #767 counted unrelated preview bitmap decodes as file opens. The regression now waits for the dropped texture and master switch, then checks the saved master ID, original filename and bytes.
- evidence: fix/editor-output-audit — focused Vitest run with `--repeats=15` passed, all 103 save-races-dom tests passed, scoped ESLint and `tsc --noEmit` clean.
- release: tests only; no binary change.

## 2026-12-16 zxing-852
- finding: #852's ZXing reader now takes its local WASM as an ArrayBuffer, not a Node Buffer. Read the file as a Blob and pass its exact bytes.
- evidence: integrate/deps-852 — `tsc --noEmit`, lint and all five qr-print-decode tests passed with zxing-wasm 3.1.9.
- release: runtime dependencies changed; Changed bullet queued under Unreleased, no version bump.

## 2026-12-17 own-icons
- finding: user asked which icons would look made for the app. Every icon was Lucide at its default stroke 2 (55 glyphs, 27 files) plus one inlined horns glyph at 1.5; generic glyphs stood in for print concepts (Droplet for white ink, Scan for the mask row, Wallpaper for the background row, bare 1 / 4 for cans shown), and LayerList and LayerInspector each kept their own kind-to-icon map.
- status: implemented on energee/icons, uncommitted; user is reviewing in the dev server.
- delta: user chose, from rendered mockups: stroke 1.5 everywhere; white ink = outlined sheet over a solid plate; mask = solid plate with a glint knocked out ("something that communicates metallic"); background = hatched sheet; can and four-pack glyphs. New src/components/icons.tsx holds the six glyphs (the horns moved in from MetallicToggle), KIND_ICONS and layerIcon(layer), now the one map for the Layers rows, the inspector header and the Add layer menu, so the inspector header shows the mask and background glyphs too. index.css sets `.lucide { stroke-width: 1.5 }`. The cans buttons take their name from aria-label (existing "One can" / "Four-pack" strings, no new locale key). Guide sentence in preview.mdx updated; its screenshots still show the old icons.
- evidence: @ 9faee8ed + working tree. tests/icons.test.tsx written first and failed on the missing module, then 8 pass. Full suite `npm test -- --maxWorkers=2`: 231 files, 2635 tests pass. `npx tsc --noEmit`, `npm run lint`, `npm run build` pass; `npx knip@6.38.0` printed no findings; `node scripts/check-release.mjs origin/main` passes. Live check in Chrome (dev server, dark theme, desktop width, 2x display): all 30 mounted 24-grid icons compute stroke-width 1.5px; the Metallic mask and Background rows, the white ink toggle and the cans buttons draw the new glyphs; the cans group is 18.25px tall, the same as the View mode group. Not checked: light theme in the app, a 1x display (row icons are 13px, so a 1.5 stroke is about 0.8px there), phone width, the desktop build.
- delta (follow-up, same session): user asked "make DIscard / Restore Icons" after seeing the recovery bar, then "restore is confusting" (Lucide History), then, shown four alternatives, "idk green seems more appropriate" and "i dont like any icons". Result in TabsShell.tsx: Discard is an icon button (Lucide Trash2, size="icon", aria-label and title from the existing "Discard" string); Restore keeps its word and takes the success colour in the soft-fill pattern (bg-success-soft text-success-text), set by className because it is the only green button. The close dialog's Cancel / Discard / Save keeps its text. Discard on the bar still drops the snapshots with no confirmation. Guide sentence in workspace.mdx updated.
- evidence (follow-up): tests/recovery-dialog-dom.test.tsx changed first each time (red, then 11 pass); recovery-open suite passes. Seen in the user's Orca browser tab at 1x, dark theme: 26px soft-red trash button and a soft-green Restore (text rgb(52, 211, 153) on success at 14%). Light theme not looked at.
- delta (merge of main at 29d4b266, #855): conflicts in LayerInspector, LayerList and TextEditor resolved by hand. #855 removed the kind icon from the inspector header, so the inspector no longer uses layerIcon; the Layers rows and the Add layer menu do. LayerList keeps main's LockOpen and row hover; TextEditor keeps main's useCallback with the WhiteInk glyph in place of Droplet.
- release: binary-impacting; Changed bullet queued under Unreleased, no version bump. Cosmetic only, so no release recommended on its own.
## 2026-12-16 in-place-soft-wrap
- finding: [ux/med] src/components/InPlaceRichField.tsx:30 — editing a single paragraph with a wrap width forced every line and run onto a single row.
- status: done
- attempts: 1/3
- delta: the 2D editor inherits wrapping and justification through styled runs, preserves the outline and places the caret at the opening pointer. Soft wraps do not add stored paragraph breaks.
- evidence: energee/edit-label-text-in — 136 tests across seven focused preview, gesture and app suites passed (happy-dom logged localhost:3000 connection refusals). Scoped ESLint, npm run build and check-release origin/main passed. Orca: one warning paragraph across 13 rows in Label, Mask and Compare, caret on the clicked row, 13 columns after rotation, Enter produced a second paragraph.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.

## 2026-12-16 single-rich-editor
- finding: [ux/med] src/App.tsx:2437 — the inspector repeated the rich text box even while editing the same layer on the sheet.
- status: done
- attempts: 1/3
- delta: the type icon opens the sheet editor in 2D; Tab advances through layers. The inspector keeps specialized inputs and provides an alternative for 3D, hidden or clipped text and unavailable previews.
- evidence: energee/edit-label-text-in — 397 tests across 20 targeted suites passed. Scoped ESLint, npm run build and check-release origin/main passed. Orca: edited an empty Name, tabbed to Description, checked the Warning in Label, Mask and Compare, inspector content in Rendered and Can, ABV and Style inputs, and focused fallback at 250% zoom.
- release: binary-impacting; Changed bullet queued under Unreleased, no version bump.

## 2026-12-16 text-formatting-toolbar
- finding: [a11y/med] src/components/TextEditor.tsx:493 — active formatting looked like hover; a formatting click could also select the layer underneath or deselect the current layer.
- status: done
- attempts: 1/3
- delta: distinct pressed colors and larger formatting icons, initial caret inside the line, measured placement anchored to the sheet, and toolbar presses isolated from canvas selection.
- evidence: energee/edit-label-text-in — 432 tests across 12 focused suites before the final color adjustment. Orca: all four toggles active together, focus and selection retained, toolbar centered across a viewport resize. After changing the pressed fill to neutral, scoped ESLint, npm run build and check-release origin/main passed; Orca confirmed Bold and Uppercase retained their neutral fill and inset outline, distinct from hover.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.

## 2026-12-16 floating-inspector

- finding: selecting a layer on desktop displaced the artwork and moved controls away from the selection.
- status: done
- attempts: 1
- delta: floating layer-specific tools, expandable properties and actions, drag and keyboard placement, and automatic placement beside the selection when an expanded panel cannot fit above or below. Inline edits and canvas gestures hide the bar; phone sheets keep their layouts and drafts.
- evidence: energee/edit-label-text-in — 508 tests passed in 33 focused suites, scoped ESLint passed, npm run build passed with the existing chunk-size advisory, and node scripts/check-release.mjs origin/main passed. Orca: the 900 × 567.77 px preview stayed fixed across selection, the warning's properties moved left of its text, dragging and Enter reset worked, and the inspector yielded to inline editing in Label, Mask and Compare. Verified Rendered/Can fallback fields and portrait/landscape phone sheets. Refreshed the workspace screenshot from the running editor.
- release: binary-impacting; Changed bullet queued under Unreleased, no version bump.

## 2026-12-17 inspector-flow

- finding: Common formatting took extra clicks, changing layers lost the open settings, and a fast property reset could share the original edit's undo step.
- status: done
- attempts: 1/3
- delta: Click selected text or press Enter on the canvas to edit. Keep the active properties section across layer changes, expose alignment, fit and QR style directly, and keep the tabs next to the toolbar. Re-anchor on pane resize and keep resets independently undoable.
- evidence: energee/edit-label-text-in — 577 tests passed in 45 focused suites, scoped ESLint passed, npm run build passed with the existing chunk-size advisory and node scripts/check-release.mjs origin/main passed. Orca: exercised Label, Mask, split comparison, Rendered/Can fields, drag vs. edit, reset and undo, light and dark sections, narrow desktop and both phone layouts. Verified canvas selection, in-place editing, Escape and properties in an isolated macOS Tauri development build. Updated the guide screenshot from the running app.
- release: binary-impacting; updated Unreleased notes, no version bump.

## 2026-12-17 direct-inspector-controls

- finding: The floating inspector still required nested clicks for frequent adjustments and duplicated number and matching placeholder fields. Identifying a layer on the sheet required selecting it.
- status: done
- attempts: 1/3
- delta: Direct typography, position, ink and plate controls; first-click size replacement and hover resets. Preserve the selection through inline font changes and switch text layers without leaving edit mode. Edit numbers on the sheet, keep custom hints independent of linked names, and highlight between list and sheet without changing selection. Updated the operator guide and workspace image.
- evidence: energee/edit-label-text-in — 997 tests passed in 62 focused suites, scoped ESLint passed, npm run build passed with the existing chunk-size advisory, and node scripts/check-release.mjs origin/main passed. Orca: verified both hover directions with and without a selection, lock, drag, resets, ink panels, font selection, multiline text, linked rename and custom ABV hint, decimal stepping, invalid values, Tab, Label/Mask/split editing, Rendered/Can fallback and both phone layouts. Verified opening the ABV editor from the keyboard in the isolated macOS Tauri build. Guide screenshot served as image/webp.
- release: binary-impacting; updated Unreleased notes, no version bump.

## 2026-12-17 continuous-selection-frame

- finding: Hover cleared on mouse-down before the click selected the layer, leaving a visible gap. The two outlines differed in color and geometry and the grips used fixed offsets.
- status: done
- attempts: 1/3
- delta: Keep a single neutral outline through the press, center the corner and edge grips, keep grip size constant under zoom and hide resize targets while typing or locked. Updated the operator guide and screenshot.
- evidence: energee/edit-label-text-in — 416 tests passed in 21 focused suites, scoped ESLint passed, npm run build passed with the existing chunk-size advisory and node scripts/check-release.mjs origin/main passed. Orca: compared hover, held press and selected bounds on light stock and dark art, checked row-to-canvas selection, typing and locked states, measured all eight handle centers at 100% and 150%, resized at 150% and canceled with Escape.
- release: binary-impacting; updated Unreleased notes, no version bump.

## 2026-12-17 stroke-swatch

- finding: The fill hid part of the floating stroke swatch, which showed the same weight for every width.
- status: done
- attempts: 1/3
- delta: Show the whole outline next to fill. A heavier stroke grows inward without closing the center. A slash marks off; hover and the accessible description report the width in the selected unit.
- evidence: energee/edit-label-text-in — 234 tests passed in 6 focused suites, scoped ESLint and npm run build passed (existing chunk advisory), and node scripts/check-release.mjs origin/main passed. Orca: compared thin, default, maximum and off states, black, white and colored ink, matched the width readout to the picker, and checked the refreshed operator screenshot served as image/webp.
- release: binary-impacting; updated Unreleased notes, no version bump.

## 2026-12-17 compact-colour-picker

- finding: The fixed-width palette overflowed the floating popup by 5 px, clipping the slider handles and creating a scrollbar. The stroke and fill shapes were hard to distinguish.
- status: done
- attempts: 1/3
- delta: Pair a solid fill circle with a variable-width stroke ring. Fit the palette to the panel with clearance for both handles, retaining vertical scrolling only when the available height cannot hold the controls.
- evidence: energee/edit-label-text-in — 234 tests passed in 6 focused suites, scoped ESLint and npm run build passed (existing chunk advisory), node scripts/check-release.mjs origin/main passed. Orca: zero horizontal and vertical overflow in Stroke at 1500×900 and 1080×560, including off at 1080×560, and Fill at 1080×560. Visually checked both slider extremes and the updated guide image.
- release: binary-impacting; updated Unreleased notes, no version bump.

## 2026-12-17 save-from-floating-fill

- finding: PR #855 CI found two keyboard save tests looking for the hex input before opening Fill.
- status: done
- attempts: 1/3
- delta: Open the toolbar picker in both save flows. Keep the assertions for short hex expansion and preservation of a preceding Style edit.
- evidence: energee/edit-label-text-in — 116 tests passed across save-races and colorfield, scoped ESLint and Knip 6.38.0 passed.
- release: tests only; no additional release note.

## 2026-12-17 in-place-choice-stroke
- finding: [UX/med] src/components/InPlacePlainField.tsx:80 — editing Style replaced the outlined canvas text with a fill-only input.
- status: done
- attempts: 2/3
- delta: plain and rich editors share the canvas stroke width and colour rules. The input leaves room for the outline at both ends. The suffix inherits it, not the validation message.
- evidence: energee/edit-label-text-in — 47 preview tests passed and all 35 app-v3 DOM tests passed on rerun after concurrent inspector edits. Scoped ESLint, npm run build (chunk-size advisory) and check-release origin/main passed. Orca production preview: selected Style from Layers and on the sheet, typed and reopened it, checked black, custom blue and disabled strokes, ABV with suffix and validation, and rich Name.
- release: binary-impacting; Fixed bullet queued under Unreleased, no version bump.

## 2026-12-17 inspector-keyboard-formatting
- finding: [a11y/med] src/components/TextEditor.tsx — formatting a word with the keyboard moved focus from the toolbar button to the text field.
- status: done
- attempts: 2/3
- delta: update the live range when wrapping a word. Chromium moved focus into the field on replacing the range. Assert focus stays on Bold before leaving the inspector row and when toggling one word twice.
- evidence: energee/edit-label-text-in — isolated outline and keyboard fixes against 9faee8ed4c: 103 tests passed across 8 suites, scoped ESLint and npm run build passed (existing chunk-size advisory). Orca production preview: Style retained its outline while typing and after Enter, Shift+Tab to Bold, toggle a selected word twice and leave the toolbar. Release check against origin/main passed in the shared worktree.
- release: binary-impacting; queued an Unreleased fix, no version bump.

## 2026-12-17 keep-plain-inspector
- finding: [UX/med] src/App.tsx:2323 — clicking selected Style replaced the floating tools and suggestion picker with a bare input.
- status: done
- attempts: 1/3
- delta: only a rich text edit replaces the floating inspector with its own toolbar. Single-line fields keep the inspector available. The canvas font and size controls restore the selection without taking keyboard focus away from the inspector's own formatting buttons.
- evidence: energee/edit-label-text-in with floating inspector — 233 tests passed across 11 focused suites, including the previously failing test and the new word-selection case. Scoped ESLint, npm run build and check-release origin/main passed. Orca production preview verified empty and filled Style, second click, typing, clearing, filtering and choosing suggestions by mouse and keyboard, switching to ABV and rich Name, whole-line formatting and recovering the on-label selection from font size. Existing happy-dom localhost:3000 warnings and Vite chunk-size advisory.
- release: binary-impacting; queued the floating controls note under Unreleased, no version bump.

## 2026-12-17 centered-stroke-preview
- finding: [KISS/low] src/components/ColorField.tsx — toolbar stroke preview looked uneven while changing width.
- status: done
- attempts: 1/3
- delta: draw both circles around the same SVG origin.
- evidence: energee/edit-label-text-in — 29 focused tests, npm run build and check-release origin/main passed. Orca barcode screenshots and matching circle centers at 53, 35 and 1 px.
- release: binary-impacting; queued an Unreleased fix, no version bump.

## 2026-12-17 simplify-ink-picker
- finding: [KISS/low] src/components/ColorField.tsx — print settings separated colour entry from the palette.
- status: done
- attempts: 1/3
- delta: put the palette and separate hue rail first, group the preview with colour entry and eyedropper, and keep print settings below saved colours.
- evidence: energee/edit-label-text-in — 32 tests passed across colorfield, field-input, inspector-rerender and undo-popup DOM suites. Scoped ESLint, tsc --noEmit and check-release origin/main passed. Inspected fill and stroke screenshots in Orca.
- release: binary-impacting; updated Unreleased, no version bump.

## 2026-12-17 layer-actions-no-reset
- finding: [KISS/low] src/components/LayerInspector.tsx — visibility and lock overrides inserted reset arrows in Layer actions.
- status: done
- attempts: 1/3
- delta: removed both reset arrows while preserving mixed-selection controls.
- evidence: energee/edit-label-text-in — 104 inspector DOM tests and release metadata passed. Verified hidden and locked state visually in isolated Orca inspector. App suites and build blocked by unrelated missing manual guide bindings in App.tsx.
- release: binary-impacting; queued Unreleased change without version bump.

## 2026-12-17 position-guide-anchors
- finding: [KISS/medium] src/components/LayerInspectorSections.tsx — guide controls did not separate the reference line from the layer edge, or support custom guides.
- status: done
- attempts: 2/3
- delta: anchor visually in Position, preview each alignment, keep offsets editable and save custom lines with the layers using them. Give each guide action a separate undo step.
- evidence: energee/edit-label-text-in — 713 tests in 30 focused files, scoped ESLint, npm run build and check-release origin/main passed. In Orca at 1550×980 and 390×844 checked Style, custom guide recovery, preview, Escape, arrow and Shift nudges, offset reset, detach, rotation, binding menu, guide movement, deletion and undo.
- release: binary-impacting; queued Unreleased change without version bump.

## 2026-12-17 guide-alignment-buttons
- finding: [KISS/medium] src/components/GuidePicker.tsx — the alignment popover and instructions obscured the label.
- status: done
- attempts: 1/3
- delta: show just three alignment icons on the active line. Keep preview, keyboard selection and All guides for coincident or offscreen lines.
- evidence: energee/edit-label-text-in — 94 tests across rulers, gesture boxes, app and i18n passed, including touch selection. Scoped ESLint, check-release origin/main and isolated Vite build passed. Orca at 1550×980 and 390×844: preview, Escape, keyboard selection, All guides and both axes applied to Style. npm run build was blocked by unrelated TS2353 in tests/printer-profile-ui-dom.test.tsx:31.
- release: binary-impacting; revised the Position bullet under Unreleased, no version bump.

## 2026-12-17 guide-hover-defaults
- finding: [UX/medium] src/components/GuidePicker.tsx — a second pointer move was required even for the obvious edge.
- status: done
- attempts: 1/3
- delta: immediately preview the matching alignment under the pointer. Custom lines use the closest trim edge or centre. Keyboard activation focuses the suggestion.
- evidence: energee/edit-label-text-in — 88 tests in rulers, rulers DOM, gesture boxes and app v3 passed; scoped ESLint, tsc --noEmit, isolated Vite build and check-release origin/main passed. Orca verified all six cursor targets, bottom and left commits, hover exit, custom bottom and left suggestions, alternate selection, keyboard focus and Escape.
- release: binary-impacting; updated the existing Position note under Unreleased without a version bump.

## 2026-12-17 named-layer-properties
- finding: [UX/medium] src/components/LayerInspector.tsx — layer actions and settings used separate unlabeled icons, while unrelated content competed with Position.
- status: done
- attempts: 2/3
- delta: the sliders button names the selection and opens settings and layer actions together. Position keeps just placement controls, with explicit edits returning to the content field.
- evidence: energee/edit-label-text-in — 355 tests across 15 inspector/editor suites passed after correcting the reset-and-remove test to reopen properties following Escape (36 app-v3 tests rerun). Scoped ESLint, tsc --noEmit, isolated Vite build and check-release origin/main passed. Orca at 1550×980 and 390×844 verified Style, Position, switching to Name, page art, phone controls, guide picking and Escape.
- release: binary-impacting; updated the Unreleased inspector note without a version bump.

## 2026-12-17 cmyk-controls-and-export
- finding: [UX/med] src/components/ColorField.tsx — CMYK entry required typed syntax and full PDF conversion required a separate tool.
- status: done
- attempts: 1/3
- delta: edit four ink channels in the picker and choose CMYK for PDF exports in File → Export or Settings → Output. Original stays the default.
- evidence: energee/edit-label-text-in — 496 focused tests passed across 40 suites. After narrowing PDF stream types, reran 76 tests across six PDF/export suites including Ghostscript separations. Scoped ESLint, npm run build (chunk size advisory) and check-release origin/main passed. Orca verified the fill picker, decimal channel editing and the Export toggle persisting in Settings across a reload.
- release: binary-impacting; queued the picker and PDF colour choice under Unreleased, no version bump.

## 2026-12-17 printer-icc-output
- finding: [UX/med] src/pdf/build.ts — CMYK conversion could not target a printer-supplied output profile.
- status: done
- attempts: 1/3
- delta: optional local CMYK output profiles for print/art PDFs, sRGB conversion and exact profile embedding. No PDF/X declaration. Separate masks and explicit CMYK recipes keep their existing encoding.
- evidence: energee/edit-label-text-in — 355 tests across 29 suites including Ghostscript conversion reference, separations, PDF streams and storage. After correcting the UI test picker type, all 10 UI tests and scoped ESLint passed again. Production build passed (Vite HTTP module externalization and chunk-size advisories), release metadata against origin/main passed, npm production audit found zero vulnerabilities. Orca production preview imported Ghostscript default_cmyk.icc, rejected the RGB monitor profile without replacing it, retained the selection across reload and removed it. No press proof or PDF/X certification.
- release: binary-impacting; added Unreleased printer-profile note, no version bump.

## 2026-12-17 printer-icc-soft-proof
- finding: [UX/med] src/canvas/draw.ts — the editor showed only unprofiled colours after choosing a printer ICC profile.
- status: done
- attempts: 1/3
- delta: per-tab Proof colors compares the original with printer inks mapped to sRGB across artwork views and in-place text. The mask and export inputs remain independent.
- evidence: energee/edit-label-text-in — 311 tests across 31 suites passed including ICC, canvas, profile races, in-place text and PDF separations. Scoped ESLint, npm run build and check-release origin/main passed. Orca production preview with Ghostscript default_cmyk.icc: green (0,255,0) mapped to (106,189,69), blue (0,0,255) to (58,83,164), mask samples unchanged, originals restored on toggle and profile removal. Inspected Rendered and Can with proof enabled. Screen simulation only, not press verification.
- release: binary-impacting; added Proof colors under Unreleased, no version bump.

## 2026-12-17 print-profile-verification

- finding: Knip classified the Ghostscript executable used by the color tests as a missing npm binary.
- status: done
- attempts: 1/3
- delta: Declare the existing CI-provided system executable alongside Poppler.
- evidence: feat/print-color-management — 390 tests in 24 suites passed, including ICC, separations and proofing. Scoped ESLint, Knip 6.38.0, production build and release metadata passed. In Orca, imported Ghostscript's CMYK profile, enabled Proof colors, viewed the four CMYK channels and saw the warning for bright green. The isolated feat/inspector-guide-anchors base passed 729 tests in 19 suites, scoped lint, build and release metadata; verified Name properties and center-guide anchoring in Orca.
- release: color management is binary-impacting, documented under Unreleased; no version bump.

## 2026-12-17 picker-printer-gamut
- finding: [UX/med] src/components/ColorField.tsx — HEX selections did not indicate which colours the printer profile could reproduce.
- status: done
- attempts: 1/3
- delta: stripe the HEX saturation plane and show a live warning for estimated differences over 3 ΔE₀₀ with an active output profile. Direct CMYK entries remain unmarked.
- evidence: energee/edit-label-text-in — 126 tests across 11 suites, scoped ESLint, npm run build and release metadata against origin/main passed. Orca production preview with Ghostscript default_cmyk.icc and Proof colors off: verified fill and stroke, green and blue warnings, grey in gamut, and removal of stripes on CMYK entry or profile removal.
- release: binary-impacting; added gamut warnings under Unreleased, no version bump.

## 2026-12-17 in-gamut-suggestion
- finding: [UX/med] src/components/PickerGamut.tsx — the warning left the operator to find a printable colour manually.
- status: done
- attempts: 1/3
- delta: offer a one-click HEX swatch ranked by perceptual difference and checked against the selected profile. The search samples and refines rather than exhaustively comparing every HEX colour.
- evidence: energee/edit-label-text-in — 54 tests across 6 suites, scoped ESLint, production build and release metadata against origin/main passed. Orca with Ghostscript default_cmyk.icc showed and applied #74cc48 for green fill and #202020 for black stroke, each changing the warning to In gamut.
- release: binary-impacting; updated the Unreleased gamut warning bullet, no version bump.

## 2026-12-17 label-gamut-warning
- finding: [UX/med] src/useSoftProof.ts — operators could check one HEX colour but not locate affected artwork on the label.
- status: done
- attempts: 1/3
- delta: highlight original out-of-gamut RGB in magenta on art previews using the picker's profile map, independently of soft proofing. Leave direct CMYK vector inks, the mask and export data alone.
- evidence: energee/edit-label-text-in — 206 tests across 16 suites, scoped ESLint, production build and release metadata against origin/main passed. Orca production preview with default_cmyk.icc showed magenta over saturated green and blue, unchanged mid-grey with proof off, proofed mid-grey with both toggles on and unchanged mask pixels. Switching warnings off restored proof-only colours; disabling both restored original pixels.
- release: binary-impacting; queued preview gamut warning under Unreleased, no version bump.

## 2026-12-17 rendered-front-fill
- finding: [UX/low] src/three/canScene.ts:288 — rear fill missed the flat label, leaving metallic details dark.
- status: done
- attempts: 1/3
- delta: aim the Rendered fill from the front and below, retaining the can and pack lighting.
- evidence: feat/label-gamut-preview — 35 scene and CanView tests passed, production build passed, Orca showed brighter foil at 0% and 15% curve. Release check passed against merge base de0ff62; origin/main is already at 0.1.126, ahead of this branch's 0.1.125.
- release: binary-impacting; queued Rendered lighting under Unreleased, no version bump.

## 2026-12-17 rendered-foil-rim
- finding: [UX/low] src/three/canScene.ts:450 — frontal light revealed a bright transition around the gold artwork.
- status: done
- attempts: 1/3
- delta: selected the middle sample, 35% of the configured blur and no bump in Rendered only. Restore the wrapped finish when switching back.
- evidence: feat/label-gamut-preview — 35 scene and CanView tests, production build and release check against de0ff62 passed. Inspected the Lolev logo in Orca at 250% zoom, 0% curve.
- release: binary-impacting; expanded the Unreleased lighting note, no version bump.

## 2026-12-17 rendered-foil-shine
- finding: [UX/low] src/three/canScene.ts:131 — flat foil lacked moving highlights under the frontal fill.
- status: done
- attempts: 1/3
- delta: reflect angled studio strips on metallic areas in Rendered only.
- evidence: feat/label-gamut-preview — 35 scene and CanView tests, production build and release check against de0ff62 passed. Orca at 0% curve showed the highlight move from the crest to the wordmark on tilt with no console errors.
- release: binary-impacting; updated the Unreleased Rendered note, no version bump.

## 2026-12-17 wrapped-foil-shine
- finding: [UX/low] src/three/canScene.ts:152 — wrapped foil lacked the moving studio highlights in Rendered.
- status: done
- attempts: 1/3
- delta: added a tall, soft reflection for the curved metallic areas of single cans and four-packs.
- evidence: feat/label-gamut-preview — 35 scene and CanView tests, production build and release check against de0ff62 passed. Compared Orca screenshots at 0° and 35° Lighting and inspected the four-pack.
- release: binary-impacting; expanded the Unreleased lighting note to cover both can previews, no version bump.

## 2026-12-17 adaptive-recovery-dialog
- finding: [UX/low] src/TabsShell.tsx:831 — the startup recovery banner was easy to miss and offered immediate deletion.
- status: done
- attempts: 1/3
- delta: centered filename prompt for one document, dated list for several, focused Restore, Later and confirmed discard.
- evidence: feat/label-gamut-preview — 55 recovery and i18n tests, scoped ESLint, production build and release check against de0ff62 passed. In an isolated Orca origin, created two documents through the editor and verified both dialogs, Enter to restore one and both, Escape from confirmation and recovery, Later across reload, and confirmed Discard All followed by a clean restart.
- release: binary-impacting; queued adaptive document recovery under Unreleased, no version bump.

## 2026-12-17 minimal-recovery-dialog
- finding: [UX/low] src/components/RecoveryDialog.tsx:35 — icons, extra explanatory text and competing colours distracted from Restore.
- status: done
- attempts: 1/3
- delta: one monochrome prompt with local recovery times, one line for a single file and separate rows for multiple files. Only confirmed discard uses red.
- evidence: feat/label-gamut-preview — 24 recovery dialog and i18n tests including midnight rollover, scoped ESLint, production build and release check against de0ff62 passed. Inspected both layouts in Orca using real unsaved labels and exercised Enter and discard confirmation.
- release: binary-impacting; updated the Unreleased document recovery note, no version bump.

## 2026-12-17 metallic-stack-icon
- finding: [UX/low] src/components/icons.tsx:26 — the metallic mask row and plate toggles used different glyphs.
- status: done
- attempts: 1/3
- delta: use the supplied A: Stack drawing for the mask, metallic fill and stroke toggles and white ink underlay.
- evidence: feat/label-gamut-preview — 244 icon, layer list, inspector and text editor tests passed, along with production build and release check against de0ff62. Inspected the sidebar, floating toolbar and colour popovers in Orca.
- release: binary-impacting; updated Unreleased printing icons note, no version bump.

## 2026-12-17 metallic-toolbar-size
- finding: [UX/low] src/components/MetallicToggle.tsx:29 — the small boxed plate icon looked unlike the adjacent toolbar controls.
- status: done
- attempts: 1/3
- delta: 18px plate glyphs with standard icon targets; metallic state uses opacity rather than a persistent gray box.
- evidence: feat/label-gamut-preview — 164 targeted tests, production build and release check against de0ff62 passed. Orca showed the pressed metallic toggle with a transparent background, no shadow and the same 30px target as Position.
- release: binary-impacting; updated Unreleased icon note, no version bump.

## 2026-12-17 independent-print-masks
- finding: [UX/medium] src/App.tsx:741 — the only mask file covered the whole label; local White Ink adjustments required editing it externally.
- status: done
- attempts: 1/3
- delta: Add layer → Mask places independent alpha shapes on the White Ink plate. Supports inversion, knockout or white ink, duplication, reordering and embedded assets alongside the original full-page mask.
- evidence: feat/label-gamut-preview — 776 tests across 31 targeted files, production build, scoped ESLint and release check against de0ff62 passed. Orca verified SVG, WebP and PNG imports, duplicate replacement, renaming, sizing, visibility, effect and inversion, and matching metallic shapes in Mask, Rendered and Can.
- release: binary-impacting; queued under Unreleased, no version bump.

## 2026-12-17 sidebar-duplicate
- finding: [UX/low] src/components/LayerList.tsx:427 — the row menu lacked Duplicate.
- status: done
- attempts: 1/3
- delta: Duplicate selects an independent copy of a single non-page layer and retains dynamic code references.
- evidence: feat/label-gamut-preview — 326 targeted tests, typecheck, scoped ESLint and release check against de0ff62 passed. Orca verified right-clicking Name and a loaded mask, copy selection and undo.
- release: binary-impacting; queued under Unreleased, no version bump.

## 2026-12-17 duplicate-shortcut
- finding: [UX/low] src/App.tsx:2426 — duplicating a layer required a menu or inspector action.
- status: done
- attempts: 1/3
- delta: ⌘D / Ctrl+D duplicates a single selected non-page layer through the Layer menu and palette command.
- evidence: feat/label-gamut-preview — 233 targeted tests, typecheck, scoped ESLint and release check against de0ff62 passed. Orca verified ⌘D selected Name copy, the row menu displayed ⌘D, and ⌘Z restored the original list.
- release: binary-impacting; updated the Unreleased duplication note, no version bump.

## 2026-12-17 layer-shortcuts
- finding: [UX/low] src/App.tsx — rename, visibility and locking required pointer or menu interaction.
- status: done
- attempts: 1/3
- delta: Added keyboard commands and live menu hints for rename, hide/show and lock/unlock.
- evidence: feat/label-gamut-preview — 255 targeted tests, typecheck, scoped ESLint and release check against de0ff62 passed. Orca renamed Name to Brand, hid and locked it, showed Show and Unlock with their shortcuts, then reversed both toggles.
- release: binary-impacting; queued under Unreleased, no version bump.

## 2026-12-17 compact-inspector-fields
- finding: [UX/low] src/components/LayerInspectorSections.tsx — full-width settings and stacked position actions obscured the label.
- status: done
- attempts: 2/3
- delta: Paired text and image settings, moved coordinates inline and grouped Position actions, keeping touch fields stacked.
- evidence: feat/label-gamut-preview — 501 tests across 20 files, typecheck, scoped ESLint and release check against de0ff62 passed. Orca measured the Name inspector including toolbar at 269→221 px for properties and 185→122 px for Position. Changed and reset wrap width and line spacing.
- release: binary-impacting; queued under Unreleased, no version bump.

## 2026-12-18 single-line-position
- finding: [UX/low] src/components/LayerInspectorSections.tsx — Position used two rows and plain text showed unused heading scale.
- status: done
- attempts: 1/3
- delta: Put desktop coordinates and labeled icon actions on one line where space permits. Paired letter spacing with uppercase and kept heading scale available for headings, saved values, overrides and multi-selection.
- evidence: feat/label-gamut-preview — 280 tests across 12 files, typecheck, scoped ESLint and release check against de0ff62 passed. Orca on 5338 showed one Position row, opened Bind and measured the Name inspector including toolbar at 93 px for Position and 201 px for properties.
- release: binary-impacting; updated Unreleased, no version bump.

## 2026-12-18 on-label-style-suggestions
- finding: [UX/low] src/components/InPlacePlainField.tsx — Style needed a separate inspector input for suggestions.
- status: done
- attempts: 1/3
- delta: Shared the suggestion list and keyboard handling across the inspector and on-label text editor. The list uses the inline toolbar's placement and session boundaries.
- evidence: feat/label-gamut-preview — 262 tests across 12 files, typecheck, scoped ESLint and release check against de0ff62 passed. Orca on 5338 verified filtering, arrow/Enter and pointer selection, custom Rye Saison learned and undone in one step, and inspector pickers in Rendered and Can.
- release: binary-impacting; queued under Unreleased, no version bump.

## 2026-12-18 rank-choice-suggestions
- finding: [UX/low] src/components/useChoiceList.tsx — frequently chosen suggestions stayed in template order.
- status: done
- attempts: 1/3
- delta: Remember explicit picks per field locally, rank by frequency then recency, retain original order for unpicked options.
- evidence: feat/label-gamut-preview — 263 tests across 12 files, typecheck, scoped ESLint and release check against de0ff62 passed. Orca verified pointer and keyboard picks, the 2:1 order, a 2:2 recency tie, filtering in Rendered and persisted counts in another tab on an isolated origin.
- release: binary-impacting; queued under Unreleased, no version bump.
## 2026-12-17 Rendered and Can first entry

- finding: [UX/med] src/three/canScene.ts — opening a 3D preview paid for runtime model and lighting conversion, CPU mask readback, and a second artwork program for the hidden reverse.
- status: done
- attempts: 1/3
- delta: prepare on intent, reuse a completed scene for 30 seconds, bake the geometry and studio lighting, classify foil on the GPU and trim corners in the shader. Compile only the visible subject, overlapping uploads. Draw the artwork once: the reverse is stock on a sheet and inside the aluminum on a wrap.
- evidence: perf/preview-shaders on 4f63cacf. Native WKWebView compared the last change against double-sided artwork across 30 matte/foil views (flat through full bend, rear, seam, single can and pack). One fewer program each; draw calls 3 → 2, 4 → 3 and 16 → 12 respectively. Front-on flat matched exactly. All channel deltas over 8/255 were within two pixels of reference edges. No GL errors. Driver cache not reset; no first-ever latency claim.
- verification: 236 tests across 28 suites, build, lint, Knip, can bake check, native studio/foil parity and release check against origin/main passed. Orca showed Starter in Rendered, Can and four-pack after returning via Mask.
- release: binary-impacting; Changed under Unreleased, no version bump.

## 2026-12-17 first 3D frame 22–26

- finding: [UX/med] src/three/canScene.ts — shader work began after large uploads and every edit replaced artwork storage.
- status: done
- attempts: 1/3
- branch: perf/preview-idle over perf/preview-shaders (924edc08ad). Release steward: Main.
- delta: locally learn a 3D preference over three sustained visits, then prepare once when idle. Link against the baked lighting and vertex layouts before painting. Skip hidden stock, share foil samples, reuse same-sized allocations and avoid intermediate mips where possible. Only refine a directly opened small view when that saves half the initial artwork pixels. Keep the foil mask at full density.
- measurement: Starter, production loopback WKWebView at 1440 × 960 @2x, seven fresh processes per build and starting view. Median click through rAF after the first textured draw: Rendered 250 → 219 ms (range 217–323 → 183–320), Can 230 → 224 ms (216–281 → 205–331). Shared driver cache, variable host load, not first-ever compilation or presentation. No GL errors in 28 runs. Keep canvas uploads: bitmap conversion had no consistent advantage.
- parity: 34 native scene pairs pixel-identical (matte and foil, both sides, bends, seam, pack); stable texture counts through repeated replacements and resizes. Rendered linked two programs instead of three on Starter, Can four on both. At 1024 × 768, 1559 × 984 opening artwork refined to 2341 × 1477; settled native snapshot matched the parent. No cold 2D GL or warm-return uploads. Orca verified inert hover, Rendered, Can and return to pack.
- verification: 283 tests in 33 suites including adaptive timing/cancellation, mask, zoom, proofing and PDF/PSD; TypeScript/Vite, lint, Knip, baked model, native studio and mask verification, release gate against origin/perf/preview-shaders passed. Existing Vite chunk warning.
- release: binary-impacting; Changed under Unreleased. No version bump.

## 2026-12-17 Windows preview CI

- status: done — perf/preview-idle. Windows CI builds NSIS, checks baked inputs and exercises the production executable via CDP with SwiftShader. Preserve LF for byte-hashed source inputs.
- verification: actionlint, ESLint, lockfile dry run, studio verification, release gate and 12 Node pin/model tests passed. Same harness passed on the energee/simplify production browser build under Chromium/SwiftShader. Native WebView2 and NSIS await Windows CI; no hardware coverage.
- release: CI-only tooling and checkout rules, no installed runtime change or version bump.

## 2026-12-17 Windows runner and preview entry 27–32

- status: done. CI-only fix on perf/preview-idle (179975a9): install NSIS and launch its installed app on windows-2022. Server 2025 still refused CDP after installation. All six #862 checks passed, including the four WebView2 captures in job 154226460528. Software rendering, not physical GPU coverage.
- branch: perf/preview-plates over perf/preview-idle. Reuse detached 2D artwork, mask and plan only for matching inputs, hold that artwork through the first draw, overlap asset reads with importing Three.js, and refine both plates via a worker or the original painter. Versioned local cache with eight entries / 64 MiB total. Proofed assets bypass worker and disk.
- evidence: Starter WKWebView at 1440 × 960 @2x, direct click to rAF after textured draw, three fresh processes per condition, shared driver cache and site storage. Median Rendered 297 → 284 ms and Can 287 → 269 ms, warm Mask returns 47 → 53 and 52 → 49 ms. No sub-150 ms claim. Art and mask 1800 × 1136 → 2341 × 1477. Final plate hashes matched the previous renderer and across worker and persistent-cache paths. No early asset fetches. Ignored out/preview-27-32.json.
- verification: 281 tests in 38 suites including PDF/PSD (spinner suite rerun uncached after shared cache ENOENT), TypeScript/Vite, lint, Knip, baked assets and native studio parity passed. Orca and Chromium SwiftShader exercised Rendered, Can, pack and return via Mask. Windows CI result applies to parent only.
- release: binary-impacting preview changes; Changed under Unreleased, no version bump. Release steward: Main.

## 2026-12-18 preview-stack-integration
- finding: [integration/high] PR #875 conflicted with the preview pipeline in #863.
- status: done
- attempts: 1/3
- delta: Retained GPU classification, die cuts, idle preparation and progressive previews. Applied view-specific foil lighting, supported independent masks in worker painting, and invalidated cached masks on effect and inversion changes.
- evidence: feat/label-gamut-preview with perf/preview-plates at 1a15244d — 380 tests across 28 suites, TypeScript, scoped ESLint and release check against origin/perf/preview-plates passed. Orca showed Rendered, Can, four-pack, Mask and warm Rendered with no console entries.
- release: binary-impacting; combined both branches' Unreleased notes without a version bump.
## 2026-12-17 review-color-findings
- finding: [correctness/high] src/printerGamut.ts:112, src/pdf/cmyk.ts:28, src/components/ColorField.tsx:211, :225 — review of #858/#860: neutral HEX vectors flagged out of gamut; CMYK PDF ignored embedded iCCP/APP2 profiles and APP14 transform 0; a HEX/CMYK switch on a multi-selection wrote the shown layer's colour to every peer and turned strokes on; a typed cmyk(...) dropped focus to <body>.
- status: done
- attempts: 1/3
- delta: one isNeutral predicate (layout.ts) shared by PDF, proof and gamut; embedded RGB profiles become the export transform's input; formatPatch (model/multiEdit.ts) converts each layer's own colour; the typed switch focuses the cyan field.
- attempted-in: .agents/worktrees/fix-color @ fix/review-color
- evidence: red-then-green tests in tests/printer-gamut.test.ts, tests/pdf-cmyk.test.ts (embedded source profiles), tests/app-v3-dom.test.tsx, tests/multi-edit.test.ts, tests/colorfield-modes-dom.test.tsx; tsc, full npm test, lint, knip 6.38.0 and check-release origin/main passed.
- release: binary-impacting; four Fixed bullets under Unreleased, no version bump.

## 2026-12-17 review-color-cutlist
- finding: [correctness/med] src/icc.ts:17, src/useSoftProof.ts:51, :84, :91, :117, src/pdf/build.ts:569, src/pdf/cmyk.ts:23, src/profileGamut.ts:9, src/printerProfiles.ts:51, src/components/ColorField.tsx:67, :76, :158, src/components/PickerGamut.tsx:69, src/components/PrinterProfileField.tsx:104, src/App.tsx:3003 — #858/#860 cut-list items plus a security review of embedded profile parsing.
- status: done
- attempts: 1/3
- delta: each fixed behind a red-then-green test (tests/icc.test.ts, pdf-cmyk.test.ts, pdf-cmyk-large.test.ts, printer-gamut.test.ts, profile-gamut.test.ts, soft-proof-preview-dom.test.tsx, colorfield-dom.test.tsx, colorfield-modes-dom.test.tsx, picker-gamut-dom.test.tsx, printer-profile-ui-dom.test.tsx). Docs, README, module headers and German wording updated. Deferred with reasons in PR #864: CMYK JPEG re-encoding (needs a CMYK DCT encoder), gamut LUT off the main thread, BPC in the gamut map (measured: BPC true still flags darks), useSoftProof:108, printerGamut:113/:122, eyedropper sampling the overlay, raster-tint awareness in the picker, unprofiled ink limit (cmyk.ts:43), and the plausible useExport:323, PrinterProfileField:50 and printerProfiles:29 items.
- attempted-in: .agents/worktrees/fix-color @ fix/review-color
- evidence: tsc, full npm test, lint, knip 6.38.0 and check-release origin/main passed on the final commit. The Collab ON mask golden was re-baselined with a 0 px 600 DPI raster diff (tests/goldens/collab-on-mask-unused-art.diff.png).
- release: binary-impacting; bullets under Unreleased Fixed, no version bump.

## 2026-12-17 review-color-decisions
- finding: [perf/med] src/pdf/cmyk.ts:41, [UX/med] src/useSoftProof.ts:108 — user decisions on PR #864 deferrals: CMYK PDFs stored JPEG art as Flate samples (~8x Original); a gamut-map failure also turned off a working Proof colors.
- status: done
- attempts: 1/3
- delta: src/pdf/cmykJpeg.ts, a dependency-free baseline CMYK JPEG encoder (Adobe APP14 YCCK, inverted, /Decode [1 0 1 0 1 0 1 0]) at the source's quality and chroma sampling; PNGs keep Flate. GamutUnavailable in useSoftProof turns off only the warning with its own message in five locales.
- attempted-in: .agents/worktrees/fix-color @ fix/review-color
- evidence: red-then-green tests/soft-proof-preview-dom.test.tsx (gamut-only failure) and tests/pdf-cmyk.test.ts (image stream 8.2x before; after 1.25x profiled, ~1.6x unprofiled on a noisy 4:2:0 fixture; mean ink error < 4 vs the Flate output via Ghostscript's decoder). Existing JPEG sample tests moved to a Ghostscript oracle with a 4-level tolerance.
- release: binary-impacting; two Fixed bullets under Unreleased, no version bump.

## 2026-12-17 review-color-hold
- finding: [process] Gamut warning (#860) is on hold while the user reconsiders the feature.
- status: done
- attempts: 1/3
- delta: reverted the stripes commit (cf367439, by 311cefd9). Trimmed the useSoftProof.ts:108 fix to its Proof-colors part: a gamut-map failure turns off only the warning, with no toast and no new locale string.
- attempted-in: .agents/worktrees/fix-color @ fix/review-color
- evidence: tests/soft-proof-preview-dom.test.tsx "keeps Proof colors when only the gamut check fails" still asserts warning off, proof on, and no "Showing original colors" error.
- release: binary-impacting; Fixed bullet reworded, no version bump.

## 2026-12-17 remove-gamut-warning
- finding: [product] user decision: remove the Gamut warning feature (#858 picker gamut row, #860 preview highlight) entirely, while it is still unreleased.
- status: done
- attempts: 1/3
- delta: deleted src/printerGamut.ts, src/profileGamut.ts, src/components/PickerGamut.tsx and their tests (printer-gamut, profile-gamut, picker-gamut-dom). useSoftProof is Proof colors only (no Mode union, warning state, busy or GamutUnavailable). Removed the toolbar toggle, PickerProfile provider, picker row, --gamut-mask CSS, SoftProof.warningOnly, eight locale keys in all five locales, docs (export, inspector), README text and the gamut-only Unreleased CHANGELOG bullets. inkOf is back to main's. Kept isNeutral, profile parsing, transforms and every CMYK export path.
- attempted-in: .agents/worktrees/fix-color @ fix/review-color
- evidence: grep for gamut/warningOnly/PickerGamut/Out of gamut/toggleWarning/removed keys over src, tests, scripts, docs-site, README, .agents/conventions.md and learnings.md returns nothing; tsc, lint, knip 6.38.0, check-release and full npm test pass.
- release: binary-impacting; removed unreleased bullets rather than adding a Removed one, no version bump.
## 2026-12-17 compact-layer-properties
- finding: [UX/low] src/components/LayerInspector.tsx — showing one layer's name made the sliders button wider than Position.
- status: done
- attempts: 1/3
- delta: show the name in the tooltip, accessible label and properties panel. Keep the count on the button for multiple layers.
- evidence: energee/edit-label-text-in — 114 tests across inspector escape, uppercase, app v3 and phone shell passed. Scoped ESLint, isolated Vite build and check-release origin/main passed. Orca verified matching 30px Position and sliders buttons, the Style title and editable name.
- release: binary-impacting; revised the Unreleased inspector note without a version bump.

## 2026-12-17 review-inplace-fixes
- finding: [correctness/important] #855 in-place editing and floating inspector review (draft-final [2] [4] [8] [9] [11] [12] plus the #855/#858/#859 cutlist items for these files): hidden toolbar status, undefined rich start, focus dropped to body before Backspace, undo lost in a retained rich session, Tab trapped in the pill, lock named "locked", pill stuck at the opening box, no-op font marking the session edited, pre-17 WebKit range copy, number step precision, IME Enter, CSSOM-rounded pane size, stale row hover, aria-pressed on disclosures, multi pill size, stale comments and headers.
- status: done
- attempts: 1/3
- delta: each behaviour fix has a red-then-green test in tests/layerinspector-dom, inplace-editor-dom, app-ux-commands-dom, layerlist-dom or floating-inspector-dom. Not reproduced, left unchanged: InPlaceRichField:101 picker restore race (happy-dom). Not attempted: FloatingInspectorGrip:82 inert pointerleave; App.tsx:239 inert tab-out was checked by hand in Chrome (Tab from Description landed in ABV's editor). Follow-up: in-place edits now key their history step per session (App inPlaceStep), so typing after an undo mid-session is its own step (tests/app-v3-dom). Left for a decision: InPlacePlainField decimal comma (an existing test pins "5,8" kept as typed) and LayerInspector:250 single-layer name on touch (#859 chose icon-only).
- attempted-in: .agents/worktrees/fix-inplace @ fix/review-inplace
- evidence: fix/review-inplace — npm test (one load timeout in gesture-boxes, passes alone; CI test job green), tsc --noEmit, npm run lint, knip 6.38.0 and check-release origin/main (see PR). Vite dev server at 1500×950: barcode at 0.5pt shows the warning under a 340px toolbar that keeps its place; Tab from pill Size reaches Layer properties then Finish editing; multi-select sliders and Position both 30px with 16px icons; ≠ marks above the swatches for Barcode + Name; ABV 150 shows "Must be at most 20." under the toolbar.
- release: binary-impacting; queued Fixed bullets under Unreleased, no version bump.
## 2026-12-17 review-guides-857
- finding: [correctness/high] scripts/generate-lib.ts:389, src/model/layers.ts:49, src/components/LayerInspectorSections.tsx:144, src/model/editGestures.ts:26, src/components/Rulers.tsx:428, src/components/GuidePicker.tsx:172, src/useGuideAnchors.ts:33 — #857 review findings 3, 5, 6 (guide reset half), 7, 10, 13, 14, plus the #857 cutlist items (guideAnchor.ts:35, useGuideAnchors.ts:92, inspector.mdx:11, LayerInspectorSections.tsx:87 PRE, and the #857 nits).
- status: done
- attempts: 1/3
- delta: each finding reproduced red first (generate, model-master-changes, model-edit, model-guide-anchor, gesture-boxes-dom, rulers-dom, mastersave-review-dom tests), then fixed; 2881 tests green.
- attempted-in: .agents/worktrees/fix-guides @ fix/review-guides
- evidence: fix/review-guides — npx tsc --noEmit clean; npm test 243 files / 2881 tests passed; npm run lint clean; npx knip@6.38.0 clean; node scripts/check-release.mjs origin/main passed.
- status-detail: done except the deferrals below.
- ruling: not changed, with reasons in the PR: layers.ts:111 (an out-of-repo vendored renderer, not reproducible here); LayerInspector.tsx:292 (clearOverride is still the variant reset for every other control, but #857 deliberately took the badges off Show and Lock, pinned by layerinspector-dom's #name-actions test, so a variant's Show/Lock override has no inspector reset; a design call for the user); useGuideAnchors.ts:83 (reproduced: a dragged guide saves pointer noise; rounding in model space needs two exact page-space assertions in gesture-boxes-dom changed, because BLEED_SHIFT is off the 0.01pt grid); useGuideAnchors.ts:102 (needs a new five-locale failure message); ScrubField.tsx:174 (touch layout, needs on-device measurement first); the guideX "Horizontal guide" badge naming (a copy decision for the user). Known gap: undoing a guide move leaves the tab's free copy at the moved point.
- release: binary-impacting; Fixed bullets queued under Unreleased, no version bump.

## 2026-12-17 review-guides-857-decisions
- finding: [UX/med] src/components/LayerInspector.tsx, src/model/editLabel.ts, src/useGuideAnchors.ts — the user's rulings on three #866 deferrals: the guide ≠ match keeps layers in place, toggling Show/Lock back to the master clears a variant's override, dragged guides snap to output pixels.
- status: done
- attempts: 1/3
- delta: match re-anchors via attachInPlacePatch (replaces the offset copy); patchLayers clears an enabled variant's enabled/locked override that lands on the master's value; add/move store guide points on 72/OUTPUT_DPI pt. Each reproduced red first (gesture-boxes-dom, model-edit).
- attempted-in: .agents/worktrees/fix-guides @ fix/review-guides
- evidence: see the validation line in PR #866 for this revision.
- ruling: the guideX badge wording still waits on the user.
- release: binary-impacting; Fixed bullets under Unreleased, no version bump.

## 2026-12-17 review-guides-857-badge-names
- finding: [UX/low] src/components/LayerInspectorSections.tsx:88, src/components/LayerInspector.tsx:74 — guideX (a vertical line) was labelled "Horizontal guide" and guideY "Vertical guide" in the reset badge and mixed mark, the reverse of the picker's "Vertical guide at …".
- status: done
- attempts: 1/3
- delta: swapped the two labels in both places (the locale keys already exist in all five locales, unchanged); guideX/guideY doc comments in layers.ts name the line direction. Red first: layerinspector-dom "names guideX the vertical guide and guideY the horizontal guide"; four existing assertions updated to the approved wording.
- attempted-in: .agents/worktrees/fix-guides @ fix/review-guides
- evidence: npx tsc --noEmit clean; npm test 243 files / 2892 tests passed; npm run lint clean; npx knip@6.38.0 clean; node scripts/check-release.mjs origin/main passed.
- ruling: user approved item 7 (name guides by line direction everywhere).
- release: binary-impacting; Fixed bullet under Unreleased, no version bump.

## 2026-12-17 guide-load-error
- finding: [fail-fast/med] src/App.tsx:770, src/useGuideAnchors.ts:118 — guide detach and delete report "Still loading." after render-source assembly has already failed.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/guide-load-error @ fix/guide-load-error
- delta: shared missing-box feedback now reports a useful failure in all five locales while retaining pending-load feedback. Both actions leave shared guides and owners unchanged while unavailable, and succeed in place after recovery. Added the recovery instruction to the guide documentation.
- evidence: RED before implementation: `npx vitest run tests/gesture-races-dom.test.tsx -t 'guide (detach|delete)'` exited 1, with 2 failed, 2 passed, 14 skipped; failed detach and delete both expected "Cannot change guides because the label could not load. Fix the loading error and try again." but that message was absent (local://56.log).
- evidence: GREEN after implementation: `npx vitest run tests/gesture-races-dom.test.tsx -t 'guide (detach|delete)' --reporter=verbose` exited 0, with 4 passed, 14 skipped in 4.06s (local://57.log). Covers failed and pending detach/delete, untouched owners/guides, and successful retry without movement. Real-timer harness emitted React act warnings; no full checks or browser verification run by this worker.
- release: binary-impacting; Fixed bullet queued under Unreleased, version unchanged; release steward and broader verification owned by Main.
- evidence: fix/guide-load-error — npx tsc --noEmit, npm test (2939 passed), npm run lint, npx knip@6.38.0 and node scripts/check-release.mjs origin/main passed. Orca with unavailable fonts: both Detach X and Delete on the ruler showed the failure message, leaving ABV attached to the same 0.335 in guide.
## 2026-12-17 decimal-comma-number-input
- finding: [correctness/med] src/model/fields.ts, src/components/InPlacePlainField.tsx — on-label number input kept `5,8` as raw text but rejected it during validation and print resolution, and arrow steps could not parse it.
- status: done
- attempts: 1/3
- attempted-in: .agents/worktrees/decimal-comma @ fix/decimal-comma
- delta: share plain-decimal parsing for validation and stepping; comma input keeps its stored and printed spelling, arrow steps keep its separator and precision, and fractional limits remain numeric. Period input and the existing raw-text regression remain. Mixed or invalid decimal spellings are rejected without being normalized by an arrow step. Updated the operator guide's number-input sentence.
- evidence: RED before implementation: `npx vitest run tests/model-fields.test.ts tests/inplace-editor-dom.test.tsx tests/plan-layers.test.ts --testNamePattern='comma|decimal|typed number'` exited 1, 3 files failed / 13 tests failed (2.54s command time). `5,8` had aria-invalid=true, stepping returned no edit instead of `6,8`, and print resolution returned `{ abv: "Expected a number." }`.
- evidence: GREEN: `npx vitest run tests/model-fields.test.ts tests/inplace-editor-dom.test.tsx tests/plan-layers.test.ts tests/model-resolve-layers.test.ts tests/text-editor-dom.test.ts` exited 0, 5 files / 211 tests passed (2.69s command time). The run emitted happy-dom localhost:3000 ECONNREFUSED diagnostics; no tests failed. No full-suite, build, lint or browser checks run here; the main agent owns those checks.
- release: binary-impacting; concise Fixed bullet queued under Unreleased, no version bump or release operation.
- evidence: fix/decimal-comma — npx tsc --noEmit, npm test (2962 passed), npm run lint, npx knip@6.38.0 and node scripts/check-release.mjs origin/main passed. Orca: 5,8 stepped up to 6,8 and back, 20,1 blocked export, and iPhone 15 emulation accepted 5,80. npm run generate plus pdftotext confirmed 5,8 in the print PDF.
## 2026-12-17 release-0.1.126
- status: done
- delta: prepared Captiva 0.1.126 from d8b79afd, with the queued notes and synchronized desktop and npm versions. The two later review follow-ups are not part of this snapshot.
- evidence: release/0.1.126 — npx tsc --noEmit, npm test (2935 passed), npm run lint, npx knip@6.38.0 and both release checks (origin/main and --release label-lab-v0.1.125) passed.
- release: binary-impacting; publication requires separate merge approval.

## 2026-12-18 preview-shaders integration
- finding: [integration/high] PR #861 conflicted with main after 0.1.126 shipped.
- status: done
- attempts: 1/3
- delta: Integrated main through 8de45d13 and kept preview preparation under Unreleased rather than in the published 0.1.126 notes.
- evidence: perf/preview-shaders — 95 targeted tests across 14 files, TypeScript, scoped ESLint and release check against origin/main passed.
- release: binary-impacting PR; no additional version bump.

## 2026-12-19 preview-idle integration
- finding: [integration/high] PR #862 conflicted with #861 after the 0.1.126 release.
- status: done
- attempts: 1/3
- delta: Integrated perf/preview-shaders through 105a2142 and kept idle preparation and progressive detail under Unreleased.
- evidence: perf/preview-idle — 139 targeted tests across 17 files passed (can-model rerun with the worktree-local Three.js dependency), plus TypeScript, scoped ESLint and release check against origin/perf/preview-shaders.
- release: binary-impacting PR; preserved the released notes and version.

## 2026-12-19 preview-plates integration
- finding: [integration/high] PR #863 conflicted with the updated #862 release history.
- status: done
- attempts: 1/3
- delta: Integrated perf/preview-idle through 8631134f and kept the combined artwork, foil and local preview cache note under Unreleased.
- evidence: perf/preview-plates — 244 tests across 23 files, TypeScript, scoped ESLint and release check against origin/perf/preview-idle passed.
- release: binary-impacting PR; preserved the published 0.1.126 notes and version.

## 2026-12-19 label editing integration
- finding: [integration/high] #875 conflicted with #863 after the 0.1.126 release and editor fixes.
- status: done
- attempts: 1/3
- delta: Integrated perf/preview-plates through a9b04637. Shared live toolbar placement between Style and rich text, retained IME and guide fixes, and removed unused artwork from mask PDFs while retaining inverted and knockout footprints.
- evidence: feat/label-gamut-preview — 972 tests across 39 files passed including a rerun of the shortcut suite after updating its lock label. TypeScript, scoped ESLint and release metadata against origin/perf/preview-plates passed. Orca showed the Style suggestions and the Name toolbar after switching layers.
- release: binary-impacting PR; additions and changes under Unreleased, no version bump.

## 2026-12-19 Style save and close coverage
- finding: [correctness/med] Five #875 CI cases expected a permanently visible Style input.
- status: done
- attempts: 1/3
- delta: Open Style through Edit in the save and close suites to exercise the inspector fallback with the preview unavailable.
- evidence: feat/label-gamut-preview on main b01a41d6 — 112 tests across both files, TypeScript, scoped ESLint and release check against origin/main passed.
- release: test-only correction; no additional release note or bump.

## 2026-12-19 Illustrator keyline review
- finding: [correctness/high] #769 — default curve precision missed the print tolerance, failed expansions leaked native paths, and a rejected initialization blocked retries.
- status: done
- attempts: 1/3
- delta: Integrated main 5fd7f4bd, retaining the bundled-font proof guard and CanvasKit lock entries. Raised stroke precision, released paths on failure and reset failed initialization.
- evidence: feat/ai-export-runtime — 35 tests passed across ai-expand, ai-format-proof and tauri-capabilities. Production build, scoped ESLint, npm dependency tree and release metadata against origin/main passed.
- release: binary-impacting; WebAssembly policy note under Unreleased, no bump. Draft pending exporter integration and Illustrator verification.

## 2026-12-19 release-0.1.127
- status: prepared
- delta: Captiva 0.1.127 from main 5fd7f4bd. Synchronized the npm, Cargo and Tauri versions and collected the queued release notes.
- evidence: release/0.1.127 — 14 release and updater configuration tests passed, plus both release checks (origin/main and --release label-lab-v0.1.126).
- release: binary-impacting; merging the release PR publishes automatically.

## 2026-12-19 Illustrator outline pass and builder
- finding: [correctness/high] #769, #597 tasks 3 and 4 — the proof rejected live keylines and embedded unused fonts.
- status: done
- attempts: 1/3
- delta: The proof uses buildAiFile and includes an expanded text keyline. Each visible glyph and barcode bar has its own fill; the print writer retains the page boxes and White Ink without embedding fonts.
- evidence: feat/ai-export-runtime on main 69a519f3 — 354 tests across 25 files, production build, scoped ESLint and release metadata passed. Collab off/on print, art and mask PDFs matched main byte-for-byte. Regenerated proof: pdffonts listed no fonts; pdfinfo showed 576 by 360 pt trim, 4.56 pt bleed; Ghostscript separated White Ink. Illustrator verification is still open.
- release: binary-impacting; WebAssembly policy under Unreleased. No menu change or version bump.
## 2026-12-19 versioned updater URLs
- finding: [correctness/high] Pending offers could point at downloads removed by the next Pages deployment. The 0.1.126 Apple Silicon Pages URL returned 404 after 0.1.127 went live.
- status: fixed on fix/versioned-updater-urls
- delta: Keep latest.json on Pages, but link downloads to the exact GitHub release that supplied the signatures.
- evidence: fix/versioned-updater-urls on 69a519f3 — generated feeds for 0.1.126 and 0.1.127 matched all eight published archive URLs, SHA-256 digests and signature files. 22 targeted tests and the release check against origin/main passed.
- release: feed generation only; no binary or version change. Already cached offers require a fresh check.

## 2026-12-19 QR destination editor
- finding: [UX/med] QR link editing did not distinguish fixed destinations from generated links or explain placeholder values.
- status: done
- attempts: 1/3
- delta: Added explicit modes, base and source controls, empty-field feedback and a clickable resolved preview. Only web URLs can open externally. No change to QR encoding or existing templates.
- evidence: fix/qr-destination-editor on eebef38f — 271 tests in nine files, TypeScript, scoped ESLint, offline locked Cargo check and release metadata against origin/main passed. Orca verified a new QR, mode switch, path joining and keyboard source selection. Native external browser launch not exercised.
- verification: fix/qr-destination-editor stacked on #879 at 7b26d5f0 — 323 tests across 16 files, TypeScript, scoped ESLint and release metadata against origin/fix/refresh-expired-update passed.
- review: fix/qr-destination-editor after 4e918206 — preserved literal path separators, removed the URL.canParse dependency and named encoded placeholders. 107 tests across six files, TypeScript and scoped ESLint passed. Orca confirmed `beer-style` and the placeholder notice. Older WebKit simulated by removing URL.canParse in the DOM test.
- release: binary-impacting; Changed under Unreleased, no version bump.
## 2026-12-19 in-app updater recovery
- finding: [correctness/med] DesktopUpdater kept missing download URLs for retries and hid pending actions among preview controls.
- status: done
- attempts: 1/3
- delta: Drop expired offers on download HTTP 404/410. Retry and manual checks revalidate the feed, show the replacement version and wait for confirmation. Moved update actions and progress to the top right.
- evidence: fix/refresh-expired-update — 103 tests in nine files, TypeScript, scoped ESLint and release check against origin/main passed. Orca with simulated Tauri IPC showed the header at 1024px and exercised 404 → Try again → new offer → Install → Restart to finish. No native installer run.
- release: binary-impacting; Changed and Fixed under Unreleased, no version bump.

## 2026-12-20 Host Captiva Guide alongside the updater (#629)
- finding: [UX/med] Operators needed a local development server to use the guide.
- status: implemented on feat/host-guide; public availability awaits a Pages publish
- delta: Help opens the searchable guide. Release and feed republish workflows include its static export in the same site as the updater and web app; guide failure does not block updates.
- evidence: feat/host-guide — 69 menu-related and 25 publishing/pin/docs test passes, scoped ESLint, actionlint, app production build, guide typecheck and static build. Local Pages layout: 14 guide pages, 36 paths and 77 fragments checked; browser Help opened the intended URL, mobile Help showed the action, and static search for “barcode” opened Layers and survived reload. Native APIs tested with mocks. No deployment or native package smoke.
- release: binary-impacting; Help → Captiva Guide under Unreleased → Added, no version bump.

## 2026-12-19 Illustrator builder parity and inventory (#597, #769)
- finding: [correctness/high] Expanded keylines closed the Lolev wordmark's o counter and left small gaps near the warning's i-dots.
- status: fixed on feat/ai-export-runtime; Illustrator and physical scan gates open
- delta: Preserve even-odd keylines, bridge folded interiors, and compare builder output with print on RGB, process plates and White Ink. Added raster PPI and decoded sample checks, shipped and synthetic fixtures, and a code matrix.
- evidence: feat/ai-export-runtime on 379eb6d4 — 192 tests across 17 files, production build, scoped ESLint, Knip and release metadata passed. All 168 backed linear and dots QR combinations decoded. Extra halo-only controls: 16 of 36 unreadable on both outputs (all linear symbols on dark, UPC-A on texture). No Illustrator resave verified.
- release: binary-impacting; existing Illustrator preparation note under Unreleased, no version bump or app command.
## 2026-12-19 release-0.1.128
- status: done
- delta: Captiva 0.1.128 from main a8bbb639, including the updater and QR destination editor.
- evidence: fix/qr-destination-editor at 21f99cc9 — 10 QR and semantic colour tests, scoped ESLint, Orca preview and PR checks passed after correcting the slug contrast. release/0.1.128 — 14 release and updater configuration tests passed, plus release checks against origin/main and --release label-lab-v0.1.127.
- release: 0.1.128 patch release requested; synchronized npm, Cargo and Tauri versions and dated the queued notes.

## 2026-12-20 Headless QR capacity validation (#849)
- finding: [fail-fast/med] scripts/generate-lib.ts — --check accepted QR payloads that the print encoder rejected during generation.
- status: fixed on fix/queue-849
- attempts: 1/3
- delta: Validate resolved QR payloads with the print encoder and resolved style, rotation and error correction during preflight. Report the layer and encoded byte count without writing output. Cover UTF-8, reference expansion, disabled and empty layers, --set replacement and batch error collection.
- evidence: fix/queue-849 — npm test -- tests/generate.test.ts tests/generate-cli.test.ts tests/qr-options.test.ts passed 99 tests across three files. Spawned CLI cases using the actual Lolev master and a values job confirmed that 1,300 ASCII bytes fail both --check and generation at H, while both succeed at L; --check and failures create no output directory.
- release: non-binary CLI validation and tests only; no Unreleased entry or version bump.

## 2026-12-19 Illustrator export in the editor (#597, #769)
- status: tasks 10–15 done on feat/ai-export-runtime; draft pending Illustrator acceptance
- delta: Added Export Illustrator and As in both export modes and all five languages. Kept the selected path private to the label and tab, including late writes. Missing glyphs and invalid codes offer Show layer. No new filesystem grants.
- evidence: feat/ai-export-runtime — 512 tests across 28 files, TypeScript, scoped ESLint, Knip, production and docs builds, and release metadata against origin/main passed. Checked the menu and filtered palette. Chrome downloaded label.ai through the production worker: 576 × 360 pt trim, no fonts, White Ink Separation with OP/op true and OPM 1. Dialog tests used mocked Tauri APIs; no packaged desktop or Illustrator acceptance claimed.
- release: binary-impacting; Illustrator commands under Unreleased → Added, no version bump. Hold release for Illustrator verification.

## 2026-12-20 Open Recent path disambiguation (#847)
- finding: [correctness/low] Matching filenames under matching parent folders produced indistinguishable Open Recent rows.
- status: done
- attempts: 1/3
- delta: Expand each matching filename's folder suffix only as far as needed, retaining filesystem roots, Windows drives and UNC server/share distinctions. Preserve literal backslashes in POSIX filenames and folders. Native menu rebuilds retain the original open paths and escape ampersands in the titles.
- evidence: fix/queue-847 — 34 focused tests passed across recent, appmenu-recent-dom and tabs-open-recent-dom; scoped ESLint passed for the implementation and changed suites.
- verification: POSIX, Windows drive and UNC path fixtures exercised pure titles and the mocked Tauri menu rebuild/open flow. No packaged macOS, Windows or Linux native menu run; build and release checks remain with the release steward.
- release: binary-impacting; Fixed bullet under Unreleased, no version bump.

## 2026-12-20 Packaged Illustrator export smoke (#597, #769)
- finding: [correctness/high] The macOS webview announced worker readiness twice while loading CanvasKit. The second post reused a detached mask buffer and the export failed before Save.
- status: fixed on feat/ai-export-runtime; Illustrator certification still blocks release, not code review
- delta: Send each full-resolution export job once, including after a repeated worker readiness message. Regress with a real transferred mask and compare with direct builder output.
- evidence: feat/ai-export-runtime — 95 tests in seven export suites, TypeScript, full lint, Knip, production build, release metadata and ad hoc signed macOS package passed. macOS 27.2.1 arm64, isolated bundle ID: opened Été IPA.label with texture and mask, saved through File → Export, cancelled As, then rewrote the same .ai without another dialog. Identical bytes, 576 × 360 pt trim, no fonts, overprint on, 320 × 200 RGB texture and all 64,000 White Ink tint samples verified. Not an Adobe round-trip or printer proof.
- release: binary-impacting; macOS mask export fix under Unreleased, no version bump.

## 2026-12-20 Empty Layers translation (#848)
- finding: [correctness/low] The empty list always displayed English.
- status: done
- delta: The message follows the active language, including changes with an empty document open.
- evidence: fix/queue-848 — 107 tests across LayerList, i18n and typing rerender suites and production build passed. Opened an empty master in the French browser UI and saw “Aucun calque.”
- release: binary-impacting; queued under Unreleased → Fixed, no version bump.

## 2026-12-20 release-0.1.129
- status: draft on release/captiva-0.1.129; publication blocked by #769 Illustrator acceptance
- delta: Synchronized the patch version and collected the Illustrator, guide, Open Recent, empty Layers and QR preflight changes.
- evidence: release/captiva-0.1.129 — 11 release tests, production build, release notes extraction and Cargo metadata passed. No Illustrator round-trip certification or publication.

## 2026-12-21 PSD writer upgrade (#874)
- finding: [correctness/high] ag-psd 31.0.3 wrote nonfinite type bounds; PhotoCraft rendered black lettering and misplaced text.
- status: done on dependabot/npm_and_yarn/ag-psd-34.2.6 (34.2.8)
- delta: Approved PhotoCraft-only comparison for this update. All changed bytes accounted for by finite text bounds and QR component indices. Restoring only the old type records gave zero changed pixels on all three fixtures. Photoshop remains unverified.
- evidence: 200 tests across 10 suites, scoped ESLint and production build passed on the PR branch. Reviewed 600 DPI comparisons in tests/goldens/README.md.
- release: binary-impacting; PhotoCraft text correction under Unreleased → Fixed, no version bump.

## 2026-12-22 In-place editing on rendered labels
- finding: Rendered, Can and four-pack previews required leaving the view to edit label content and layout.
- status: implemented on feat/rendered-editing
- delta: The shared editor uses visible label coordinates for text, selection, gestures, guides and inspector placement. Empty space or Space-drag orbits; right-drag pans.
- evidence: 623 tests across 47 suites, production build, Knip and ESLint excluding local `.superpowers` mockups passed on feat/rendered-editing. Unfiltered local lint reported only two unrelated `can-mock.js` files. Orca production smoke covered first-character placement, ABV validation, nudges, resize, drag, rich selection and replacement, shared four-pack edits, undo/redo and orbit. Touch covered by automated tests, not hardware.
- release: binary-impacting; queued under Unreleased → Added, no version bump.

## 2026-12-22 Mask text colors (#888)
- finding: Opening the native text field replaced plate colors with artwork ink.
- status: fixed on feat/rendered-editing; Mask and Compare retain the live draft on the plates beneath native selection.
- evidence: 239 tests in 13 suites, production build and scoped ESLint passed. Orca verified rich selection, ABV and suffix in Mask, selection crossing the 50% divider and restoration of Label colors.
- release: binary-impacting; Unreleased → Fixed, no version bump.

## 2026-12-21 release-0.1.130
- status: prepared on release/captiva-0.1.130; publication requires separate approval.
- delta: Patch release for direct editing in Rendered and Can views and Mask text colors (#888), the PhotoCraft PSD text fix (#874) and dependency updates.
- evidence: 11 release tests, locked Cargo metadata and production build passed on release/captiva-0.1.130.

## 2026-12-21 Save As tab title
- finding: [correctness/med] src/App.tsx:1309 — Captiva 0.1.130 showed Untitled for a saved label with no Name value, despite the tab tooltip carrying its file path.
- status: fixed on energee/save-as-untitled-tab
- delta: Tab and window titles use the filename without `.label` after Open or Save, including Save As. Only a tab without a filename uses the Name layer or localized Untitled. Starter already has Name; custom masters and export metadata are unchanged.
- evidence: On energee/save-as-untitled-tab, 272 tests in 15 suites, scoped ESLint, production build and release check against origin/main passed. Orca showed Batch 2026.v2 above Mountain Ale artwork and Summer Draft from Name in a new unsaved tab.
- release: binary-impacting; queued under Unreleased → Fixed, no version bump.

## 2026-12-21 Rounded text outlines during editing
- finding: [correctness/med] src/components/previewOverlay.ts:149 — native text strokes introduced sharp corners when editing outlined text in Label.
- status: fixed on energee/save-as-untitled-tab
- delta: The canvas keeps painting outlined drafts under native selection and caret, including plain inputs and rich text.
- evidence: On energee/save-as-untitled-tab, 240 tests in 11 suites, scoped ESLint, production build and release check against origin/main passed. Orca showed rounded text while typing, selecting and deselecting. Three text regions outside the selection highlight and spellcheck underline had zero changed pixels between selected and deselected screenshots.
- release: binary-impacting; queued under Unreleased → Fixed, no version bump.


## 2026-12-22 Preview recovery after GPU restart
- finding: [correctness/high] src/canvas/draw.ts:94 — Captiva 0.1.130 displayed an empty background after WebKit terminated its unresponsive GPU process overnight. The exact cause of the hang is unknown.
- status: fixed on fix/recover-preview
- delta: Release cached page canvases after 30 seconds away, refresh preview bitmaps from existing bytes on return or graphics reset, defer hidden recovery and keep the previous frame until replacement.
- evidence: On fix/recover-preview, 74 tests in 10 suites, scoped ESLint, production build and release check against origin/main passed. Orca showed a WebP texture restored after a simulated 2D context reset (sample RGBA 24,26,30,255 → transparent → original); no native GPU crash induced.
- release: binary-impacting; queued under Unreleased → Fixed, no version bump.

## 2026-12-22 release-0.1.131
- status: prepared on release/captiva-0.1.131
- delta: Patch release for label filenames in tabs and window titles (#889) and rounded text outlines during editing (#890).
- evidence: On release/captiva-0.1.131, 11 release tests, locked Cargo metadata, production build, release notes and metadata checks against origin/main and label-lab-v0.1.130 passed.

## 2026-12-22 release-0.1.132
- status: prepared on release/captiva-0.1.132
- delta: Patch release for preview recovery after graphics resets and long suspensions (#892).
- evidence: On release/captiva-0.1.132, 11 release tests, locked Cargo metadata, production build, release notes and metadata checks against origin/main and label-lab-v0.1.131 passed.

## 2026-12-22 Preview scratch memory and graphics recovery
- finding: [performance/med] src/canvas/draw.ts — background cleanup released page layers but held full-resolution art tints, blue masks and independent mask variants while the source bitmap lived.
- status: done
- attempted-in: improve/production-readiness @ c35e8563
- delta: Drop derived canvases at the existing 30-second grace boundary. Keep decoded sources and the displayed plate intact.
- evidence: Orca Chromium, 2048×1024 shared bitmap, two tints and four print-mask variants over three paint/release cycles. Retained scratch capacity (width × height × 4, not process RSS or VRAM) went from 48 MiB to 0 MiB after each release. Repaint sample remained RGBA 17,34,51,255. On the Starter can, three WEBGL_lose_context cycles restored a 1508×1616 buffer with no GL error; before/after screenshots were pixel-identical. This did not reproduce or identify the overnight WebKit GPU hang. 103 tests in eight targeted suites passed.
- release: binary-impacting; background memory fix queued under Unreleased, no bump.

## 2026-12-22 Spreadsheet production runs
- status: done
- attempted-in: improve/production-readiness @ c35e8563
- delta: Headless generate accepts CSV batches and named export presets. Validation points to the job, spreadsheet row and remedy.
- evidence: 115 generator tests passed. With masters/lolev.master, --check accepted two rows with quoted commas and embedded line breaks, --preset print wrote two PDFs, and a bad second UPC returned 1 naming CSV row 3 without creating an output directory.
- release: CLI and documentation only, no desktop change.

## 2026-12-22 Print workflow and desktop reliability audit
- status: done
- attempted-in: improve/production-readiness @ c35e8563
- delta: tests/print-workflow.test.ts exercises the real PDF and Illustrator export builders, compares embedded ICC data, checks CMYK, alpha, White Ink overprint, outlined type, keylines and barcode geometry, and inspects Ghostscript separations. Not an Illustrator open/re-save test.
- evidence: Isolated macOS WKWebView (WebKit 22625.2.8.11.9) retained edits across 30 switches among five tabs and recovered text, then text with 4096×4096 PNG, after two forced host exits. The large PDF worker job produced 16,548,763 bytes in 7.68 s; three scaled prints were byte-identical. Two-second host suspension retained state. Seven supplemental suites passed (128 tests). Offscreen WKWebView stayed hidden; no system sleep, packaged Tauri, visible native 3D recovery or native Save dialog was tested.
- evidence: Integrated verification on improve/production-readiness: 263 tests in 16 focused files passed, scoped ESLint, npm run build and node scripts/check-release.mjs origin/main passed. Vite reported a chunk size warning.
- release: Audit and print tests do not affect the binary. Hold the background memory improvement for the next patch; no evidence that the underlying GPU hang is resolved.

## 2026-12-22 Unit-test contract audit
- attempted-in: improve/production-readiness @ c35e8563
- scope: 262 original Vitest files and 27 Rust tests across three modules. Compared observable outcomes with the operator guide, release notes, known regressions, independent format examples and documented policies. Configuration and CSS checks are not user-flow or pixel proof.
- delta: Replaced retired planner self-tests with real conversion and rendering, removed the unused inspector More disclosure suite, and tested row updates through the DOM rather than React's comparator. Add Layer persists its edited content when resolved against a fresh master. Updated the base/variant and 3D editing guidance.
- finding: Legacy custom QR conversion lost the historical M default when EC was absent. Preserve M on conversion; new QR layers retain L. The regression compares actual planned output for omitted, explicit M and explicit L.
- status: done
- evidence: improve/production-readiness — npm test -- --maxWorkers=5 --testTimeout=45000 --hookTimeout=45000 passed all 3,210 tests in 261 remaining files. cargo test --locked passed 27/27; cargo fmt --check, npm run lint, npx knip@6.38.0, npm run build and node scripts/check-release.mjs origin/main passed.
- decision: Renaming a layer changes only the current label. The existing label override and separate explicit promotion match the user's decision. Corrected the plan and operator guide; no runtime change.
- decision: Round decimal ties away from zero (see the precision entry below).
- release: The legacy QR correction changes installed output. Fixed bullet queued under Unreleased; recommend a patch, no version bump.

## 2026-12-23 Consistent edit precision
- status: done
- attempted-in: improve/production-readiness @ c35e8563
- delta: Use nearest rounding with ties away from zero for edits. Convert typed dimensions before rounding, preserve 0.0001 pt barcode modules in both inspectors and on resize, and leave imported precision intact on focus.
- evidence: 486 tests passed in 18 focused files, including signed ties, near ties, drag sums, resize ratios and unit round trips. Orca showed 4.425 pt as 4.43 pt and 0.06145 in as 0.0614 in on blur. npx tsc --noEmit, npm run lint and node scripts/check-release.mjs origin/main passed.
- release: Installed editing behavior changes. Fixed bullet under Unreleased; include in the next patch, no version bump.

## 2026-12-23 Production readiness
- attempted-in: improve/production-readiness @ c35e8563
- status: implemented; native Adobe certification and the cause of the overnight GPU hang remain open.
- save/recovery: The old open-master-art-767 assertion fix held in five runs. Fixed a separate race where a delayed image from a previous master reached a replacement document. Tested both replacement kinds, interruption during a write, crash/reopen with art and edits, and concurrent edits/deletion while promoting. Interruption is simulated, not a power-loss guarantee.
- print: Compared real PDF, AI and PSD exports for small and 600 PPI masks. Disabling PSD mask interpolation corrected White Ink at all sampled points without changing the ImageIO artwork render. Ghostscript, Poppler and macOS ImageIO verified separations, geometry and composites; 37 scoped tests passed. /tmp/Captiva-print-proof.zip includes the exports, observations and manual Adobe checklist. Illustrator, Photoshop and Acrobat were unavailable. The PDF-compatible AI and merged PSD checks do not certify native editing or press output.
- graphics: Reuse the four-pack within a scene, skip identical resizes and handle resets during compilation or while parked. 77 scoped tests passed. Chromium/Metal: zero new texture/storage allocations over six warm transitions, identical pixels after three live resets and one parked reset. Still dispose and release the context on exit; no proof of a fix for an overnight WebKit hang.
- layers: Save Master offers unchecked whole-layer promotion. Copy, cut and paste carry assets and formatting, remap copied dependencies and create label-only layers. Chrome checked cross-tab transfer, default-off promotion, opting in and cancel. A packaged WKWebView exposed separate Cut eligibility and tab-focus issues not visible in synthetic clipboard events.
- mutation: node scripts/mutation-persistence-print.mjs killed all 12 targeted faults with four green controls before and after. These probes cover save ordering, recovery, legacy conversion and print geometry, not a repository-wide mutation score.
- evidence: npm test -- --maxWorkers=5 --testTimeout=45000 --hookTimeout=45000 passed 3,292 tests in 264 files before the WebKit refinements. After adding Cut eligibility 225 tests in seven files passed.
- final: 95 clipboard/command tests across five suites passed after the tab-focus change. TypeScript, lint, knip 6.38.0, production build, debug macOS bundle and release metadata passed. Orca verified cross-tab Copy, Cut and Paste in isolated Chrome and packaged WKWebView, including consecutive transfers from newly selected tabs and one-step undo on desktop. The browser build retains its chunk-size warning.
- release: Binary-impacting. Added and Fixed bullets queued under Unreleased; recommend the next feature release, no version bump.

## 2026-12-24 Print, master review and desktop candidate

- attempted-in: improve/production-readiness @ 906c88403 (local app snapshot; no version bump).
- print: File → Export → Print Preflight and the automatic export review check the measured plan. Tested barcode group clearance including outlines, tiny type, missing assets, effective resolution and bleed. Orca on production web: 4.50 pt Volume triggered the advisory; Show layer returned to its size field. Native arm64 RC: clean preflight via command palette. A tab leaving review releases Quit.
- artwork: Compared the four 600 dpi Collab art/mask on/off plates to the reviewed, faded reference rasters without changing baselines. No approved customer label/input pairs were available. Not a press or Adobe signoff.
- master: Toggling the Volume promotion in the browser changed the affected list from empty to two unsaved tabs. Uses known tabs and readable recent label metadata, not a directory scan or image-byte comparison.
- maintenance: Separated document history/edits and persistence/recovery. The shipped 0.1.132 writer → candidate edit/save → fresh reopen probe passed with isolated generated stores, not a user profile.
- evidence: Integration run: 3,328 passed, two failures, one separately invoked upgrade probe skipped. Corrected warning contrast and waited for asynchronous cancellation. Both failed suites passed on rerun (104 tests in five suites). The broader export/DOM run passed 227 tests. Build (tsc + vite, chunk warning), lint, knip 6.38.0, 27 Rust tests and release metadata passed. npm production audit clean; cargo audit passed with eight allowed warnings including rustix and tokio unsoundness advisories.
- release: Binary-impacting. Queued print and master review under Unreleased. Local isolated macOS arm64 candidate /tmp/Captiva-candidate.KiAduB/Captiva-RC-arm64.zip passed ad hoc codesign, SHA-256 and ZIP checks. Not notarized or published. Recommend a release after stability review.
- stability: Isolated WKWebView smoke (209.6 s, six document switches, 24 view transitions, six PDFs, two background returns) completed without hangs or failures. Aggregate observed WebKit RSS peaked at 2,098 MiB; includes unrelated processes. Eight-hour launchd run started, not yet a pass. Report and stop command: /tmp/Captiva-candidate.KiAduB/evidence/overnight.txt. This does not establish the cause of the overnight hang.

## 2026-12-24 Background return, memory and large documents
- branch: `improve/production-readiness`, local macOS arm64. Binary-impacting; queued under Unreleased, version unchanged. Isolated evidence: `/tmp/Captiva-reliability.XfsyFs/`. The previous candidate ZIP predates these fixes.
- overnight: The run above failed at 3h44m after 438 PDFs and three resize errors. Rendered had activated, but the monitor still found the palette. Reproduced a self-resizing overlay and a stale query with suspended exit animations in WKWebView. Kept overlay geometry stable and removed the palette immediately on close. Seven view switches plus four on the final build passed with no observer errors and a fresh search. The precise historical trigger is unconfirmed; no new overnight pass claimed.
- memory: On generated 1024×512 pixels, six PSD readbacks dropped from 12 to 2 MiB peak canvas capacity and from 12 to 0 retained. Closed-source derived canvases fell from 4 to 0 MiB with identical displayed pixels. These are backing-store dimensions, not RSS or VRAM. On the packaged build, the host and only its resource-coalition WebKit processes totaled 418 MiB at open, 1,571 MiB sampled after the third export and 721 MiB after settling. This short sample cannot establish a long-term bound.
- desktop: Ad hoc signature verified. Opened three isolated labels with 4096² art and masks. Exercised palette selection and reentry, Can, four-pack, window resize, minimize/restore with WebContent suspended 32s, tab switching and closing. Preview survived resume; three native saves of one PDF matched byte-for-byte (41,665,446 bytes each, one page, 4096² RGB and spot-separation images). Physical sleep/wake and moving between monitors remain untested: one Retina display attached; scale-change regressions cover CSS-size-preserving changes.
- performance: M4, Node 24, three labels with 1,200 filled text layers, five measured iterations. Median model/CPU ms before → after: open 19.13 → 17.13, edit 6.32 → 4.14, undo 6.21 → 3.75, switch 6.18 → 3.83, PDF 643.78 → 667.34. Same resolved and PDF hashes. No export speedup. Additional 1024² and 2048² raster workloads passed content, order, history and White Ink checks; excludes UI, worker transfers and native disk I/O.
- dependencies: Fixed rustix and tokio unsoundness, replaced two yanked versions and migrated direct ttf-parser to Fontations. Locked cargo tests: 30 passed. `cargo audit --json`: zero vulnerabilities, three unmaintained warnings (zbus_names, zvariant, zvariant_derive). Linux-only through the two Tauri plugins requiring zbus 5; awaiting https://github.com/tauri-apps/plugins-workspace/issues/3716. No suppressions.
- checks: Targeted Vitest batches passed (397 in 26 files and 721 in 28 files, overlapping). Build (TypeScript and Vite), ESLint, knip 6.38.0, packaged desktop build, strict codesign verification and release metadata passed. Not notarized, published or release-qualified.
- stability: Final isolated 90-second WebKit cycle: three switches, 12 view checks, three PDFs with distinct correct titles, 35.3 seconds hidden, opaque preview on return, no failures or hangs. Label 2 matched the packaged PDF hash. Peak sampled host + WebKit RSS 1,891 MiB (15 samples, 24 unrelated WebKit processes excluded at last sample). `final-soak/` and `diagnostics/` under the evidence directory above. Verified failure screenshots, UI/command state and memory data on a background error and safety limit, last-good screenshots when a renderer or host could not respond, and `stopped` on SIGTERM. Recommend a fresh overnight run before release.

## 2026-12-31 Master review and repeat export checks

- branch: `improve/production-readiness` (local worktree, based on `1bacc3729`).
- master: Separated version selection from file and variant actions. The review names the destination, distinguishes included changes from optional edits, shows actual ordered text, and blocks invalid or empty overwrites. Filled-only edits can be selected without flagging the template as changed. Legacy image scaling is resolved on each side of an impact comparison. Deleting the selected variant now preserves its undo notice.
- verification: 753 tests passed in 32 targeted Vitest files covering the editor, save and tab races, master changes and impact, menu/docs and translations, and PDF verification. `npm run build`, `npm run lint`, `npx knip@6.38.0` and `node scripts/check-release.mjs origin/main` passed. Vite still warns about chunk sizes.
- browser: Opened an isolated `.master` and two `.label` fixtures. Verified desktop and phone layouts, mixed/empty/all selections, affected saved label versus unsaved tab, recovered edits, Save As review, inline naming, Escape, delete, undo and redo. Evidence: `/tmp/Captiva-master.SbQe5U/`, including `desktop-confirm.png` and `phone-confirm.png`.
- stability: Isolated WKWebView, one 165-second run (32.5 seconds hidden) and one 205-second run (two cycles, six tab switches, 24 view checks, two opaque returns, six exports). All nine PDFs matched their label, single page and fixture-derived 4096² artwork and White Ink pixels. Each of the three repeated PDFs matched its first-cycle bytes. Zero hangs or failures. `repeated/` and `final/` in the evidence directory. The runs exercised the export verifier, not the subsequent text-only review polish. No physical sleep, native save dialog or overnight claim.
- release: Installed app affected. Operator guide and `[Unreleased]` updated. No version bump or publication; keep the overnight run as a release gate.

## Master comparisons, tab updates and library management

- branch: `improve/production-readiness` (worktree based on `1bacc3729`).
- scope: Visual save and switch comparisons, opt-in sibling updates, library search and file management, undoable artwork and binding changes, byte-aware label impact.
- release: Installed app affected. User-facing changes queued under `[Unreleased]` and in the operator guide. No version change or publication.
- verification: `improve/production-readiness` local changes, 2026-12-31: 980 targeted Vitest tests passed across 52 files. `npm run build`, `npm run lint`, `npx --yes knip@6.38.0` and `node scripts/check-release.mjs origin/main` passed. Vite warned about chunks larger than 500 kB.
- browser: Two generated labels with different 4096² backgrounds. Checked library search, thumbnails, switch and cancel, optional promotion previews, affected open label and enlarged comparison on desktop and phone. A missing page background in the initial comparison led to sharing the editor's slot binding; verified the corrected preview showed the other label's own artwork and name while only its QR disappeared. Screenshots in `/tmp/Captiva-library.IshPXv`.
- stability: `node scripts/soak.mjs start --hours 8` detached job `ee.captiva.soak.1798743111512`, started 2026-12-31 13:51:53 EST. `/var/folders/s3/107twqc514q2p4tvjjmn6vzr0000gn/T/captiva-soak-RmevBY/summary.json` reported running at 197.571 s, two cycles, six switches, six PDF exports, no failures or hangs. The separate first-cycle file watcher timed out; the detached run continued. Final eight-hour result is pending, not a release pass.

## 2026-12-31 Master asset consent, comparisons and reference checks

- branch: `improve/production-readiness` local changes based on `1bacc3729`.
- scope: Save Master and Save Master As keep files separate from label edits. Review, impact and archive output use approved artwork and fonts. Extracted save, library and switch workflows from the editor. Master health checks are read-only; duplicate ID detection covers explicitly selected files.
- verification: 833 distinct tests passed across 43 scoped Vitest files (814 editor/model, 13 reference and negative-control, 6 Collab digest and exact-raster tests). The first parallel editor pass timed out under host pressure; serial runs passed. Split the combined Collab deadlines into independent byte and per-plate checks without changing expected hashes, pixels or dimensions. `npm run build` passed with the existing large-chunk warning, `npm run lint`, `npx --yes knip@6.38.0` and `node scripts/check-release.mjs origin/main` passed.
- browser: Orca at 1280×800 and 390×844 using isolated fixtures. Select All left both files unchecked. Approved only the background and inspected Label, Mask and Rendered before/after, including the enlarged view. Confirmed live health, missing image and font, broken anchor, and duplicate IDs across two files. Switched to Starter in the production build and undid it; the prior master and label artwork returned.
- print: Local Chrome, Poppler and Ghostscript against approved Collab OFF/ON references. Browser Label/Mask at 1600×1009, process art at 600 DPI, actual White Ink separation at 150 DPI, exact legacy art/mask checks at 600 DPI. Not an approval of metallic lighting, customer files or stock. CI uses pinned Chromium; no approved imagery replaced.
- release: Installed app affected. Queued file consent, comparison modes and health checks under `[Unreleased]`; updated the operator guide. No version bump or publication. The isolated soak above predates these changes.

## 2026-12-31 Foreground recovery and master revisions

- branch: `improve/production-readiness`, local macOS arm64, 0.1.132 plus working changes. Binary-impacting. Queued master repair, revision history, save protection, comparison controls, preview recovery and graphics memory changes under `[Unreleased]`. No version change or publication.
- prior soak: `captiva-soak-RmevBY` ended failed after 7,808.575 s (81 cycles, 243 PDF downloads). After native show at 21:00:14 UTC the page went hidden again at 21:00:17 until 21:01:59. The last opacity RPC took 31.5 s, the captured page showed the artwork, and the system was swapping. A timeout, not proof of a permanent GPU hang. The host now tracks actual visibility and occlusion independently of frame completion and pixel checks.
- scope: Local history stores replaced archives separately from recovery; restores require a fresh target match and a committed rollback copy. Staged repairs produce independent files. Shared review shows affected labels, while changing a saved master does not automatically replace live tab contents. Document opening, recovery and artwork ownership moved out of the editor shell.
- verification (`improve/production-readiness`, working tree): 1,263 tests across 99 relevant files passed, counting the latest run of each file (`integrated.json`, `final.json`, `library.json` under `/tmp/Captiva-revisions.TpAKn3/evidence`). Includes re-encoded SVG consent vs replacement, stale repair sources and rejected writes. TypeScript, Vite, ESLint, Knip 6.38.0 and release metadata against `origin/main` passed. Browser: staged font and reference repairs; confirmed Select All excludes the background, opened a second label's preview, dragged and keyed the wipe, panned linked panes, reset fit and inspected Label/Mask/Rendered differences at desktop and phone widths.
- resource checks: The scaled 36-DPI, two-label, three-export probe reduced concurrent workers 4 → 1 and retained scratch pixels 487,845 → 0 with six decodes in both runs. These are lifetime counters, not a measured RSS saving. The short native WebKit run `captiva-soak-jZVqf9` recovered all three times after 35+ seconds hidden (3.476, 3.790, 2.962 seconds); zero hangs or failures.
- desktop: Isolated ad-hoc signed arm64 `/tmp/Captiva-revisions.TpAKn3/Captiva-Revisions-RC-arm64.zip`, SHA-256 `2af0bda7b994a0ddead2391a5a35f2fdffb5b4823cb3f2aac69ee368b6d0981e`, passed codesign and ZIP checks, not notarized. Release-writer → upgrade → edit → reopen passed (`captiva-upgrade-ETNS24`, isolated storage). On the packaged candidate an unsaved edit survived forced exit and Restore. A property-only promotion excluded the label texture; the native comparison showed 19,136 changed pixels, rollback matched the original master bytes and left the label file untouched. The separate pending edit survived both rollback and Apply update.
- release: Operator guide updated. Stopped the preliminary soak after four cycles to include the SVG consent fix. Stopped `captiva-soak-KPN5ya` after 1,041 s, 11 cycles and 33 PDF exports (zero reported failures or hangs) because the floating monitor obscured other applications. The launchd job is unregistered. Eight-hour validation remains incomplete; hold release.
- monitor fix (`improve/production-readiness`): Test tooling only; no installed binary impact. Replaced the floating titled window with a one-point borderless window below normal applications at the menu-bar edge. macOS WindowServer reported level −1, 1×1 point, host not frontmost. `captiva-quiet.qFFqyK` passed two short hide/show cycles with actual page visibility transitions, fresh artwork, a 1440×1000 viewport and no key-window activation. Verified the host exited. The initial desktop-corner placement was fully occluded; visibility remains a required check rather than raising the monitor. Both soak test files (22 tests), ESLint on the runner and release metadata against `origin/main` passed.

## 2026-12-31 Master safety, portability and operator workflows

- branch: `improve/production-readiness`, macOS arm64, 0.1.132 plus working changes. Binary-impacting. Release notes queued under Unreleased; no version change.
- scope: Protect writes over a different master ID independently of history availability. Check selected folders for master usage, expose per-property sources, consolidate master reviews, and export a movable label/master pair. Reduce startup and repeated font work. Exercise operator workflows in isolated Chromium.
- isolation: The previously launched `captiva-soak-cBaplA` uses an earlier frozen build. Its results do not verify these changes.
- verification (`improve/production-readiness`, working tree): 1,749 distinct passing cases in 98 focused files, no failures or skips (96-file integration pass plus the overlapping 14-file font, CLI, package and browser pass after sharing the parser with the CLI). Four real Chrome journeys covered printed content after reopening, clean-profile project transfer, cancelling/switching/undoing master changes, and recovery after a renderer crash. Production build/typecheck, lint, Knip 6.38.0, locked offline Cargo check and release metadata passed. Different-ID replacement and competing writes exercised with file-handle and desktop adapter tests, not the native picker.
- visual verification: Orca production preview at 1360×910 and 390×844. Checked grouped dependencies and search, name reset and focus, saved/proposed previews and section navigation, revision history, and staged repairs (unresolved artwork/bindings still block saving a copy; discard returns to health).
- performance: compared production entry scripts from the frozen run and current build with the same Node gzip settings. 2,002,260 → 1,265,058 bytes raw and 745,326 → 408,320 gzip (45.2% less compressed JS). Starter loaded only the entry script before interaction. This measures payload, not elapsed startup time; Vite still warns about large chunks.
- release steward: installed app impacted, queued under Unreleased. Hold the cut until a fresh run on this build and native save/scan smoke checks. No version change or publication.

## 2027-01-01 production-approval-and-release-gates
- finding: [fail-fast/high] Improve production handoff: keep approved PDFs separate from an editable label, check every selected batch tab, and distinguish native suspension from hangs.
- status: done
- attempts: 1/3
- scope: `improve/production-readiness`, local changes on `1bacc3729`. Shared master and label scope review, saved-path repairs to new copies, editable portable imports, approval and batch print, preview memory, native monitor and dependency review.
- evidence: powerd recorded low-power sleep 2026-12-31 20:00:38.445 to 20:57:52.937 EST; the pending command finished 145 ms after wake. Previous 99 cycles / 298 PDFs are not an overnight pass. Active time now uses an independent Mach clock. Background occlusion, command stalls and late responses still fail checks.
- memory: 1,325 attributed samples over 155 min showed fluctuations, not proof of a monotonic leak. In the scoped Skia test, 1024×1537 RGBA tint readback fell from 6,295,552 to 4,194,304 bytes; four 256×160 preview paints held 327,680 rather than 819,200 bytes and retired to zero. Decoded pixels matched.
- verification: six isolated Chromium operator journeys passed, including direct ZIP import with fonts and artwork, edited approvals, recovered documents and emitted batch glyphs. Focused print/export checks (296), editor integration (608), model/CLI (150) and post-integration checks (108) overlap; do not sum. Nine independent print-combination cases use Ghostscript, Poppler and ZXing. Orca reviewed library, revision, usage, relink, approval and batch controls.
- dependencies: fixed four RustSec vulnerabilities in the Linux D-Bus tree and replaced yanked field-offset. npm production audit and cargo audit report zero vulnerabilities; three transitive unmaintained warnings remain. Native Rust: 30 passed. Real 0.1.132 writer → checkout reader/resave passed, using installed dependencies. ESLint and Knip passed.
- native: isolated `ee.captiva.validation.approval.uvynzd6z` RC (ad-hoc, no associations) built via Tauri including TypeScript + Vite, passed strict codesign verification and ZIP integrity. AX exercised a real open panel, folder grant, new sibling repair with only masterHint changed, cancellation and confirmed replacement with the exact reviewed ID, forced quit and recovery of an unsaved layer change and master link. Original inputs retained matching SHA-256. Approved PDF digest matched; native ZIP reimport retained the approval; two equal-name tabs produced separate valid one-page PDFs. Evidence `/tmp/Captiva-approval.uvYnZD6z/evidence`.
- monitor: AppKit and WebKit both considered the menu-bar point hidden. Lower corner, 1 pt, below normal apps, non-key and mouse-transparent: one production cycle, three verified PDFs, a real hide/return and no hangs in 112.03 s. Intentional unresolved RPC independently reported one SOAK_TIMEOUT; 28 targeted tests passed. Repeated separators in the prepared directory no longer prevent matching download receipts.
- release steward: installed desktop impact, queued in Unreleased without version changes. Hold the cut for a successful longer run and platform CI. Detached 8-hour run `ee.captiva.soak.1798844563679` started; report `$TMPDIR/captiva-soak-v8ZHHv/summary.json` pending, not a pass. No release or publication authorized.

## 2027-01-01 production-validation-and-handoffs

- scope: `improve/production-readiness`, local changes on `1bacc3729`. Display sleep, render lifetime, interrupted writes, operator workflows, master management, proof comparison, folder batches, edit history, press validation and platform qualification.
- status: implemented; qualification open. Hold release for the long run, Windows runtime and distribution checks.
- prior evidence: `$TMPDIR/captiva-soak-v8ZHHv/summary.json` stopped at 60 cycles, 180 verified exports and 0 hangs: display asleep on background return, not a completed soak. Post-fixture attributed RSS slope −34.74 MiB/hour; WebContent rose while GPU RSS fell. No steady aggregate leak established. Keep bounded decoded, encoded and idle-scene reuse.
- retention: scaled Skia failure controls after abandoning a mask draw now retain 0 bytes of new art backing store (was 163,840 full, 10,240 draft); borrowed opening frames survive. 109 scoped checks passed.
- independent runner: 36 scoped checks passed for sleep accounting and deadline/visibility failures. No power assertion or deliberate display/system sleep.
- Native WKWebView: one short cycle with hide/return verified three PDFs in 112 s, zero hangs; an unresponsive control still failed with `SOAK_TIMEOUT` and one hang. The new detached eight-hour run started 2027-01-02 02:21 UTC: `$TMPDIR/captiva-soak-61TRgH/summary.json`, launchd `ee.captiva.soak.1798856468755`. Window 1 × 1 pt, level −1, non-key, app inactive. Four cycles / 12 verified exports, zero hangs or failures at the checkpoint; not a completed run or proof of physical sleep/wake.
- Release-style browser build: inspected expanded Master Library at 1360 × 910 and 390 × 844 (panning confined to artwork), edit history, folder export and proof comparison. White Ink no longer obscures the screen art; checks with ink on and off highlighted the edited warning column. This is not press approval.
- Focused Vitest runs: 754 distinct passing cases across 72 files (including nine Chromium operator journeys; deduplicated by file and full test name). Coverage includes render disposal, interrupted saves, external changes, damaged archives, master usage/revisions, history, recovery, portable import, approval and export. Production build, lint, Knip, docs types and release metadata passed.
- Print evidence: independently generated CITRUS from `lolev.master`. Combined PDF passed 12/12 and art/mask pair 13/13 including trim and bleed, embedded fonts, plate checks and decoding UPC-A and QR in their expected positions. The clipped-barcode control failed as intended. No physical printer qualification.
- Upgrade and platform evidence: 0.1.132 writer → current reader → save/reopen passed for files and local state, not an installed updater run. Rust: 30 tests passed on each of macOS and Linux; locked Windows GNU all-targets cross-check passed. Real Ubuntu arm64 Tauri/WebKitGTK: opened an old accented filename, edited/saved/reopened, selected a folder, saved a valid one-PDF ZIP with unchanged sources and compared a matching saved proof (no changed pixels).
- Release steward: binary impact, queued under Unreleased; 0.1.132 unchanged. Isolated ad-hoc macOS bundle verified; trial updater signature accepted the bundle and rejected modified bytes. No Developer ID distribution identity, notarization, production signing or Windows installer/WebView2 run. No publishing. Production npm and Cargo audits reported no vulnerabilities; three unmaintained Linux transitives via zbus (`zbus_names`, `zvariant`, `zvariant_derive`; RUSTSEC-2026-0370/0371/0372) remain visible.

## 2027-01-01 production-candidate-and-conflict-qualification

- Scope: `improve/production-readiness`, local changes on `1bacc3729`. Shared vs label-only master review, retained workspace searches, revision/usage navigation, isolated White Ink and linked comparison controls, editor keyboard/error handling, gesture and tab extraction, competing saves, upgrade matrix, installed Windows checks and overnight reporting. No dashboard change.
- Tests: 934 distinct passing cases in 54 files, including 11 real Chromium journeys and 15 independent-writer/conflict cases. Deduplicated by file and full test name across the successful reports under `out/qualification-lRn0HXpp/tests/`. Under high system load, parallel runs timed out; isolated affected files ran serially with a 20 s default case timeout. TypeScript, lint, knip, docs typegen/typecheck and release metadata passed. Test staging now waits for the actual write or committed archive, not a delay.
- Conflict guard: concurrent native writers share an exclusive sibling lock, browser writers use Web Locks and exclusive streams. Compare the reviewed file again before committing; same-mtime replacements, interrupted saves, lock collisions, queued forks and edits during writes covered. A foreign process ignoring the lock can still write between the last check and rename. Interrupted locks require operator review, not automatic expiry.
- UI: headless desktop, 320/360 px widths and short landscape checks. Verified retained usage results across revision navigation, keyboard tab stops, inline name errors and real approved ZIP comparison. The narrow preview focuses comparison controls; the short master workspace scrolls instead of clipping the results. Real magenta process artwork with an ink-only change checked in combined and paired PDF modes.
- Compatibility: 260 file/reader comparisons using tagged .70, .97, .116 and .132 and checkout writers/readers with today's dependencies, plus the .132 local-state probe. No current-reader losses. In reverse, 10 refusals and 12 lossy round trips; .132 drops approvals. This is not an installed updater test. Retain originals.
- Overnight: earlier snapshot `ee.captiva.soak.1798856468755` left running without foreground activation. At 5,343 usable seconds: 55 cycles, 165 verified PDF exports, 0 hangs, label checked-frame p95 2.01 s including inspection dwell, return p95 4.30 s, export p95 6.11/6.18/6.10 s. Confirmed peak RSS 2,278 MiB. Attribution unavailable for three WebKit PIDs across 11 samples despite all four known roles remaining visible. Not qualified. One-shot exit reporter writes `$TMPDIR/captiva-soak-61TRgH/analysis.json`; no eight-hour or candidate stability claim.
- Windows: parsed workflow YAML, inline installer and both PowerShell scripts with PowerShell 7.7.1; JavaScript syntax and six evidence checks passed. CI now checks installed version, SHA-256, Authenticode status, WebView2 previews, both document types, crash recovery and PDF contents. Not run on Windows here.
- Release steward: installed-app impact, user-facing fixes and downgrade warning queued under Unreleased. Version 0.1.132 unchanged. Built an isolated ad-hoc macOS arm64 app, DMG and trial updater archive in `out/qualification-lRn0HXpp/macos-arm64/`. Verified checksums, read-only mounted app, version, executable equality, strict signatures and trial updater accept/reject on original/altered bytes. Trial private key removed. Operator checklist in `docs/release-acceptance.md`. Hold release pending stability, platform and distribution-signing evidence; no production credentials, notarization, publish or version change.

## 2027-01-02 production-integrity-and-platform-qualification

- Branch `improve/production-readiness`, working tree on `1bacc3729`. QA evidence: `out/integrity-cTNR2Cif/`. Release steward: installed-app changes queued under Unreleased, version 0.1.132 unchanged. No production signing, publication, tag or release action.
- Restored labels require the saved content fingerprint and timestamp before reconnecting, including a final path-ownership check. Legacy or uncertain drafts stay unsaved and unbound. Desktop saves recognize abandoned markers under an exclusive OS lock, recheck before writing, and offer a separate copy for busy destinations. Unknown or empty files and links are not reclaimed. Rust lock tests (2) and formatting passed on macOS.
- Master Library owns removal and Undo. Ordinary layer renames remain label-only, optional promotions separate from shared changes and files. Preflight distinguishes missing artwork/invalid values from recommendations. Real browser verification caught two issues that DOM emulation missed: focusing a hidden image name and opening Layers over the phone inspector. Show layer now focuses Browse without opening a picker. Verified with 6 ppi artwork at 390 × 740 and desktop width; saw the recovered artwork after reload. Checked light/dark tabs, compact commands, rejection text and master selection retention. Pinching across ticks no longer changes layer geometry; touch and zoom tests passed.
- Chromium probes (prior → candidate, ms): typing median 81.5 → 85, drag 58 → 62, tab switch 134 → 142.5; single 2304 × 1536 attachment 1437 → 341 and PDF 1778 → 1562. Shared-host measurements, not a speed guarantee. Reusing advances reduced width calls 192 → 96 for the same 96 placed runs; 48-layer benchmark reproduced identical resolved/PDF hashes, White Ink and text. Eleven Illustrator matrix cases passed, sharing the actual original export for raster and plate checks.
- Prior macOS run failed after 82 cycles and 248 verified PDFs: host occluded while the display was awake. Keep that failure separate from the subsequent deliberately stopped three-cycle control (9 PDFs, 39 samples, zero hangs/failures, complete attribution). Control confirmed all four native roles and the one-point, inactive host at level −1. No foreground retries.
- Final eight-hour native run started under launchd `ee.captiva.soak.1798866700374`, `out/integrity-cTNR2Cif/overnight/` links to `captiva-soak-yn4JUJ`. One-shot analysis armed against the frozen reporter. Interim only: 6 cycles, 18 verified PDFs, 85 samples, all roles attributed, zero hangs/failures. Keep the GUI login active; inspect `summary.json` and `analysis.json` before accepting stability.
- Replaced wall-time waits and private-counter tests with observable completion, review, focus and save behavior; isolated production-build preview for browser journeys. Latest scoped results by file: 1,327 passed in 79 files including 11 browser journeys, 133 save races and 23 export UI cases. Two opt-in probes separately passed via `node scripts/upgrade-compatibility.mjs label-lab-v0.1.132`: all 8 released samples and 20 candidate samples round-trip in the candidate. Re-saving an approved label in 0.1.132 still loses print approval; open older files in the candidate, not vice versa. Vite production build, TypeScript, lint, Knip, docs types and release metadata passed. Not a full CI run.
- macOS arm64: verified 0.1.132 distribution digest and installed baseline, then verified isolated ad-hoc candidate DMG and strict app signatures, fresh and replacement executables identical, adjacent accented label intact. Both candidate launches finished inactive with no onscreen windows. Isolated identifier: not production profile migration, Gatekeeper or notarization proof.
- Ubuntu 24.04 arm64: installed a local validation package built from 0.1.132 into an isolated GUI VM. Edited and saved `Café test.label`, set Dark, upgraded twice and verified the name, preference and on-disk bytes. Cancel on an abandoned lock left the original intact; Resume committed edits. With a second process holding a live OS lock, Save As preserved the locked file byte-for-byte and wrote the edit to a separate copy. Removed/reinstalled the final package and opened that copy correctly with a clean Light profile. VM removed. Not a test of the distributed x64 AppImage.
- Windows: checked 0.1.132 NSIS digest, install/upgrade scripts and PowerShell parsing; locked `x86_64-pc-windows-gnu` all-targets cargo check passed. No Windows runtime here: actual NSIS, WebView2, profile upgrade and Authenticode checks remain for Windows CI. Hold release pending native distribution proof and completed overnight evidence.

## 2027-01-02 production workflow, safety and preview checks

- Branch `improve/production-readiness`, working tree on `1bacc3729`. Evidence: `out/workflow-mtDsoJ6E/`. Installed-app changes queued under Unreleased. No version bump or publication. Keep the release on hold.
- Left the existing overnight run untouched. Interim 32 cycles, 96 verified exports, zero hangs/failures; attribution incomplete. Its frozen reporter cannot establish qualification. The new monitor brackets snapshots with process identity and records denied/missing evidence. 51 monitor tests passed; isolated sample accounted for 24 candidates (1 assigned, 23 excluded). A new complete run is required for memory qualification.
- Approved labels write protected format 4; older approved copies must be saved here for protection. The 0.1.132 compatibility matrix had 68 comparisons, 64 preserved and four expected refusals, no silent losses. 28 approval tests passed. Failure/disconnect/concurrency checks: 181 persistence tests and five native save-lock tests passed, including killing a sandbox writer. No power-loss durability claim.
- Independent print checks: 24 tests passed. Both historical Collab references: no process differences at 600 DPI; no out-of-tolerance White Ink differences at 150 DPI (not pixel identity). Verified embedded faces, boxes, separations, overprint and code payloads. These references have transparent image slots. No matched customer CMYK/texture proofs, physical press or scanner acceptance.
- Chromium, 3072 × 2048 upload at DPR 2. Estimated RGBA capacity of retained large canvases and image bitmaps, not RSS: returning from Mask 39,897,600 → 31,718,400 bytes; editing after Rendered 74,206,376 → 31,718,400; closing the tab 16,358,400 → 8,179,200 (remaining tab only). Three isolated runs per build (D–F), median input to two frames in ms: typing 34 → 33, dragging 50 → 50, switching 70 → 66. Median per-input main-thread task time 13.1 → 12.2, 11.9 → 10.0 and 41.0 → 40.8 respectively. Concurrent test runs (A–C) were noisy and switches slower; no general latency guarantee.
- Verified private rename across tabs, source values and reset focus/Undo, explicit promotion and affected tabs, single-key opt-out, keyboard focus handoff, Save Master trapping at 640 × 400 and 390 × 604, and font search naming. Sampled text contrast minimum 5.17:1 light, 4.99:1 dark. No assistive-technology certification.
- Separated editor key dispatch, persistence/close metadata and export ownership. Build, lint, Knip, documentation types and release metadata passed. Final targeted run: 1,857 passed across 140 files (including 11 production-browser journeys), one pre-existing mobile wrong-file assertion failed. `tests/phone-files-dom.test.tsx:108` expects missing master.json for a PNG; archive validation instead reports damaged or incomplete archive. No unrelated assertion or parser change.

## 2027-01-02 operator handoff, file safety and brewery artwork

- Branch `improve/production-readiness`, working tree on `1bacc3729`. Evidence `out/operator-aQlv5CAf/`. Installed app and packaged runtime affected; notes queued under Unreleased, version unchanged. Hold release pending stability, matched customer proofs and platform qualification.
- `verified.json`: latest result per affected file, 2,701 passed across 187 files including 11 production Chromium journeys; two opt-in historical upgrade harnesses skipped. One overwrite test timed out during concurrent checks; the isolated file passed all 134 without changing timeouts. The final 16-file UI/approval run passed all 271. Build, lint, Knip, docs types and release metadata passed. Native save-lock tests: seven passed, one child fixture ignored by the parent runner and exercised as a subprocess. Staged replacement is per output, not an atomic pair or a power-loss guarantee.
- Wrong-file regression resolved: image, PDF, swapped archive types and damaged archives give distinct guidance. A rejected provisional tab rolls back without losing intervening edits. Damaged recovery records no longer starve healthy tabs. Saving/exporting while opening or importing is blocked; rapid artwork + mask import and reopen preserved both original hashes and produced no premature downloads. A denied proof write remained unapproved with an inline retryable error.
- Save Master distinguishes shared changes, private renames and separately selected files. Reviewed 30 production screenshots across light/dark and desktop/touch, including the preflight-to-approval handoff with persistent errors. Command results and proof settings no longer sit under old error toasts. Approval hover contrast 5.84:1 light, 7.14:1 dark.
- `field/results.json`: one retained Labradorite job, 4800 × 3000 artwork/mask recovered from historical PDFs. Browser round trip preserved label content and artwork, and exported the source RGB pixels. Textured UPC initially failed at 300/600 DPI. The new advisory identifies this unprotected barcode. UNAPPROVED copies with solid backing and either the historical homepage QR or a high-contrast square current beer-page QR decoded and passed plate/overprint checks at both resolutions. The historical and current QR destinations differ. No matching editable original, customer-approved master/print pair or physical scanner certification.
- `preview/`: 3072 × 2048 first paint eliminated five intermediate copies across five samples. Label/3D sequence copies fell from 25 to 10. First import canvas backing estimate 16,718,400 → 8,539,200 bytes in the production probe; later retained capacity converged. Drag and cold 3D timings varied; no sustained speed or RSS claim.
- At 06:47 UTC the existing quiet native run `captiva-soak-yn4JUJ` reported 58 cycles, 174 verified exports, zero hangs/failures, incomplete WebKit attribution. `ee.captiva.queue.aqlv5caf` is waiting in launchd on the original runner, not a second window. Only a full clean completion starts the frozen eight-hour candidate; interruption or safety failure stops the chain. Watch `out/operator-aQlv5CAf/queue/queue.log`, `queue.err` and then `overnight/{summary,analysis}.json`. Keep the GUI login active. No overnight qualification claimed.

## 2027-01-02 — PDF verification, printer handoff and editor workflows

- `improve/production-readiness`, working tree on `1bacc3729`. Evidence under `out/handoff-OutOhJyp/`. Installed-app changes noted under Unreleased: PDF code verification and print sheet, artwork progress, master search/history and shared scope, precise positioning, translated dialogs and preview retention. Hold at 0.1.132; no signing, publication, release or background job changes.
- The approval workflow now reads the actual process PDF at 300 and 600 dpi offline. UPC-A, EAN-13, Code 128 and QR values must match at both. Overlapping wrong-destination and invisible codes prevented approval/download. Imported image content is outside this check. The proof ZIP includes the PDFs, settings, revision, recommendations, scan results and hashes. The independent Poppler/GS check on the unapproved square-QR Labradorite control passed 15 checks at each resolution (`press-bRqHMaB5/`); this is not a press sign-off.
- Keep the historical sources distinct. `field/symbol-decodes.json`: the original Adobe Labradorite QR did not read at 300 dpi and read `https://lolev.beer/beer/appaloosa` at 600; art and mask also reverse Motueka and Waimea. The retained generated PDF read `https://lolev.beer` twice. Neither historical UPC decoded. The reconstructed dotted QR failed the in-app 300 dpi check despite an earlier Poppler read: no ZIP or approval persisted. The square control matched the Labradorite URL and 850051366224. Do not treat either reconstruction as an approved original.
- Blue Agate texture/mask and Ball Python texture survived import, save and reopen with exact source hashes. Both exported background rasters matched decoded source pixels; the 2400 × 1500 images measured 292 ppi with bleed. No Ball Python mask or additional approved print pairs available. See `field-check.json`. Real stock, ink, physical scans and intended links still require operator review.
- Measured reachable RGBA storage, not process or GPU residency: can scene eviction released 26.35 MiB of owned plates; replacing canvas-backed artwork with an unchanged foil mask released a 24 MiB obsolete source. Six short switches preserved output without resource growth. No proven cold 3D speedup (`preview-retention/results.json`).
- Save tests now reopen committed master bytes rather than treating the start of a write as success. Regression coverage includes private layers, promotion, replacement, Alt+arrows at a layer-list boundary, projected snap distances, and retaining texture/mask errors when a master changes without replacing the artwork. Latest scoped results per file: 1,390 passed across 86 files (`verified.json`), including 134 save races and 13 browser journeys. Load-sensitive runs used longer CLI timeouts, not changed project limits. Build, TypeScript, lint, Knip 6.38.0, production npm audit, docs types and release metadata against origin/main passed.
- Headless Chrome: keyboard, focus, virtual screen reader and axe checks; 25 surfaces across English desktop, 125% German laptop, French 320 px touch, Spanish tablet and short Portuguese layout; zero axe violations in these checks. Not native VoiceOver or physical-device certification. At 07:37 UTC the existing quiet native run reported 88 cycles / 264 verified exports, no hangs or failures, incomplete attribution. Its snapshot and queued successor predate this round and do not qualify the current changes.

## 2027-01-02 — Linked-label comparisons, typography and operator testing

- Branch `improve/production-readiness`, working tree on `1bacc3729`; evidence `out/linked-DLsnYlVQ/`. Installed app affected; queued [Unreleased] notes without bumping 0.1.132. No publish or change to the independent native stability monitor. Hold release for matching native, distribution and print proof.
- Save Master can compare live edits, saved recent contents or a chosen `.label` against the proposal. Private art and values, returning dormant variants, duplicate filenames, replaced archives, delayed reads, wrong masters, focus return and cancellation covered. Desktop and phone rendered the same 2,951 changed pixels in one sample; the saved draft retained its own values. This is a preview, not print approval or an exhaustive scan.
- Single-layer typography checks now run on opening properties, with opt-in width and line-spacing repairs, baseline edits and font warnings. Real imported regular-only face: desktop and 320 px touch identified the missing 600 weight, separated two lines at 30.42 pt (outline clearance 30.276 pt), accepted 36 pt manually and retained the weight warning. Overlap warnings use vertical glyph bounds, not stroke or exact contour collisions. Verified undo/redo, saved coordinates and unchanged type size. Shortcut search, empty results, cancel during loading, hidden layers, focus and touch surfaces exercised.
- `PerfCycle/results.json`: four runs per version for a 4096 × 3072 PNG. Released 48 MiB of full-resolution decoded bitmap capacity before preview encoding, not a measured 48 MiB RSS change. Preview pixels and flat/can/pack frame hashes identical. No cold 3D speedup; new cold Can median 320 ms. Three 24-switch CanView samples had 32–33 ms median to frame. Across 60 cycles, sampled owned bitmaps returned to zero; from cycle 12, JS grew 113,544 bytes and renderer RSS 2,473,984 bytes. No long-duration leak conclusion. `switch.json`: production app with three 1200 × 765 images, 18 measured flat switches after three warmups; median 15.95 ms from before mouse dispatch to observing the correct art color (12–30.8 ms, includes automation and readback).
- `verified.json`: latest result per affected file, 1,032 passed across 63 files, including 134 save races and 16 production browser journeys. Cases include same-named files, undo/redo, cancelled close, reopening, crash recovery, mixed invalid inputs and PDF content. Replaced render-count and CSS assertions with edit, movement, fit and recovery outcomes. Some scoped runs used a longer CLI timeout; no project limits changed. TypeScript and Vite production build, lint, Knip 6.38.0, docs types and release metadata against origin/main passed. Headless Chrome only, not full CI or a native platform qualification.

## 2027-01-02 — Shared master design, preflight, proof plates and preview performance

- `improve/production-readiness` working tree (base `1bacc3729`); evidence in `out/authoring-JF5FcH1h/`. Installed application changes: queued under `[Unreleased]` without a version bump. Updated operator guidance. Hold release pending native stability, upgrade and printer qualification.
- Master design edits shared defaults on a separate canvas. The saved label in the browser journey changed only its `masterHint`; private content, position and active variant were preserved. Checked 1280, 390 and 320 px layouts. Folder validation exercised real archives, private overrides, variants, missing assets, broken bindings, typography, changed proposals, comparison and cancellation without modifying inputs or recents.
- Preflight compared actual output before/after, cancelled the pending export on apply and reversed both type and code fixes via Undo. Destination concerns survived contrast repair. Actual QR and UPC scans matched at 300/600 dpi; unreadable and covered codes blocked approval after warning acknowledgement. Older renderers may omit optional QR backing. Use the approved PDF for reprints.
- Proof comparison exercised all four source process inks, separate White Ink and mask content, regional detail, RGB/unsupported boundaries and cancellation. Approved-only batch checks covered open tabs and folders, stale approvals, partial pairs, output limits, stable filenames and byte-identical retained PDFs on retry.
- `SceneSpeed/results.json`: headless development Chrome, three cold page contexts per mode. Median intent to first completed frame task: Can 709 → 466 ms; Rendered 446 → 463 ms (no improvement). Median tab click to frame 240 ms across 18 switches. At 60 switches backing storage was stable, JS heap up 1.05 MiB since switch 12; one live context, zero after closing. Not an overnight leak test. After fixing stale disposal listeners, `gpu-reset.json` records 12 pixel-identical restored frames across Can, Four-Pack and Rendered with parallel and synchronous compilation paths, stable program/texture counts and no GL errors.
- `verified.json`: 1,735 passed across 112 affected files, latest result per file, including 134 save races and 19 production browser journeys. Includes 12 reopened revisions across three tabs, complex fonts/variants, interrupted export and repeated crash recovery. Replaced palette layout snapshots and font parser counts with accessible selection and saved PDF font checks. TypeScript/Vite production build, lint, Knip 6.38.0, docs types and release metadata against `origin/main` passed. Scoped Vitest runs used longer CLI timeouts where needed; no project timeouts changed. Not the full suite, a native build or press qualification.

## 2027-01-02 — Captiva 0.1.133 release candidate

- `release/captiva-0.1.133`, production work through `8c6274ab` integrated with `main` at `dcbae812`. Binary-impacting: cut 0.1.133 with approval and QR downgrade guidance. No tag, publication or public updater change.
- Both metadata gates (`origin/main`, `--release label-lab-v0.1.132`), release-note extraction, locked Cargo metadata, TypeScript/Vite build and lint passed. 152 tests passed across 12 release, upgrade, preview and editor suites. DOM suites logged refused localhost requests. Headless Chromium against the matching production bundle verified zoom cancellation, Mask and Label selection and disabling shortcut hints without page errors.
- Hold publication for [operator acceptance](../docs/release-acceptance.md), including signed install and upgrade evidence, an eight-hour stability report for this build and physical printer approval.
- Publication authorized separately for PR #910. Physical printer approval, distribution signing trust and a qualifying eight-hour overnight report remain unverified. Neither unit tests nor CI installers substitute for these checks.
- Release gate corrections on `release/captiva-0.1.133`: Linux Chromium reproduced all four CI pixel discrepancies. Fractional canvas text advances put both variants at 51 Label / 38 Mask outliers on Linux ARM64 and 10 / 9 on macOS (unchanged 160 limit). Pinned Chromium 160: 83 focused checks passed per platform including negative controls. The two failing open/edit and reopen/print journeys passed in Chrome after waiting for document and command readiness. Native rustfmt passed. Windows automation now waits for an editable filename and enabled confirmation in the owned dialog; PowerShell parse, driver syntax and 57 evidence/review checks passed locally. Installed testing requires the Windows runner.
- `619b8a07`: 225 focused tests, both White Ink approval journeys, build, lint and both release metadata checks passed after gating proof approval and saving on inherited artwork. CI 53310461998 passed the Linux suite and native 0.1.132 Unicode Save As. The Windows upgrade comparison incorrectly expected a loose Cargo executable; Tauri restores that file after applying the NSIS updater marker to the shipped payload. Both installer checks now use the extracted payload digest.
