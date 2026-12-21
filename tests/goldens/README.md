# Master-as-layers migration: raster review

2026-09-04: regenerated all four PDF diffs using `scripts/golden-diff.mts`
with Poppler at 600 DPI. Each image is 4876 × 3076 pixels. The old PDFs'
SHA-256 hashes match the pre-migration values in the committed
`tests/collab-variant-goldens.test.ts`.

| State | Plate | Changed pixels | Bounding box (x,y,w,h) |
| --- | --- | ---: | --- |
| Collab off | Art | 99,275 | 4251,241,100,2505 |
| Collab on | Art | 99,275 | 4251,241,100,2505 |
| Collab off | Mask | 53,661 | 4266,256,70,2478 |
| Collab on | Mask | 53,661 | 4266,256,70,2478 |

Visual review of all four PNGs: differences are confined to the final warning
column. The generic planner leaves that final line at natural width, as the
approved spec requires; the previous renderer justified it. Volume, ABV,
description, brand, logo, name, style, info, store-cold, QR, barcode and the
collab block have no changed pixels. The new PDF hashes are locked in the test.

PSD hashes are candidate regression locks, **not a completed visual re-baseline**.
No Photoshop-rendered old/new PSD raster pair was available. `ag-psd` reads and
writes layer data but does not render editable text, vector masks and effects
into a composite. PDF comparisons cannot certify Photoshop's rendering.
The PSD tests verify exported text, run transforms, shape geometry, effects,
asset placement and missing-art behavior. Justified text exports as individually
editable placed runs inside its app-layer group so variable word gaps remain
exact; ordinary text remains one editable type layer. Page rasters now use the
same planned cover-fit rectangle as PDF/canvas. Before certifying the spec's
PSD visual gate, render the old and new PSDs in Photoshop at 600 DPI and commit
the reviewed diff PNGs alongside these candidates.

## 2026-12-21 PSD editable text bounds (#874)

PhotoCraft 0.24.6 (`photocraft-cli convert --no-gpu`) rendered the shipped
fixtures at 4876 × 3076, 600 DPI. This review was approved for the ag-psd
31.0.3 → 34.2.8 update only. It does not certify Photoshop rendering.

| Fixture | Changed pixels | Bounding box (x,y,w,h) |
| --- | ---: | --- |
| [Art, Collab off](psd-874-art.diff.png) | 938,561 | 225,0,4413,2852 |
| [Mask, Collab off](psd-874-mask.diff.png) | 698,548 | 240,0,4398,2837 |
| [Art, Collab on](psd-874-collab.diff.png) | 985,715 | 225,0,4413,2852 |

The old files wrote NaN for all four omitted `TySh` bounds on each of 40
type layers (41 with Collab). Zero bounds restore the text fills and sizing
in PhotoCraft, including the rotated warning and Collab lead-in. The only
other binary changes were nine QR `vmsk` component indices (0 → 1 through 9).
Restoring only the old `TySh` blocks in each new file produced zero changed
pixels against the old render in all three cases. The logo, barcode and QR
are unchanged. PDF digests and all file lengths stayed locked.

## 2026-11-02 laurel as an SVG image asset (Starter master)

`collab-{off,on}-{art,mask}-laurel-asset.diff.png` compare the four PDF
fixtures before and after the app stopped bundling the laurel as
`builtin:logo`: the Lolev master now carries it as an ordinary SVG image asset,
which planLayers fits by its ink box rather than its viewBox (0.009pt taller).
Only a one-pixel anti-alias fringe around the laurel's outline is red (2171 px
art, 1312 px mask, the same OFF and ON); nothing else moved. The PSD digests
move for the same path data.

## 2026-10-27 QR error correction L → Q (#542)

`collab-off-{art,mask}-qr-ec.diff.png` (2026-10-27, #542) compare the shipped
master's exports before and after its QR moved from error correction L to Q:
only the QR square is red, art and mask. Collab ON draws the same QR, so no
separate ON diff is kept.

## 2026-09-28 quiet-zone plate removed

`collab-{off,on}-{art,mask}-no-backing.diff.png` compare the four PDF fixtures
before and after dropping the barcode's filled quiet-zone plate. All four have
**zero changed pixels** at 600 DPI: on bare stock the plate was the same white
as the page, so only the PDF operators and the PSD shape (the four-knot plate)
change. Over a dark texture the quiet zone shows the art again; the white
around the bars and digits is the stroke halo.

## 2026-09-28 mask follows the glyph stroke

`collab-{off,on}-mask-glyph.diff.png` compare the mask PDFs before and after
the barcode's white ink stopped using a pill around each digit group. Both
have **zero changed pixels** at 600 DPI: these fixtures flood the plate blue,
and the barcode's white ink is that same blue, so a smaller outline does not
show. On a white mask the old plate was 9,220 px (22%) larger than the art
stroke at 144 DPI, hanging 8.5 pt below the digits; after the change the two
silhouettes match (0 px either way) for the upright UPC and the rotated template.

## 2026-09-27 barcode backing (#284)

The new `*-backing.diff.png` files compare the four PDF golden fixtures before
and after adding a continuous barcode backing. All four have **zero changed
pixels** at 600 DPI: these fixtures already have bare white stock / a flooded
white-ink mask. Their byte hashes change because the backing path is now explicit.
The PSD hashes also change; the backing exports as a four-knot editable shape in
the barcode group. Photoshop raster certification remains pending as above.

The real Blue Agate art comparison has 54,340 changed pixels, all in the barcode
backing (bounding box 3786,2627,850,253 on a 4876×3076 raster). Bars, digits and all
other artwork remain in place. See the issue-queue audit for scan evidence.

## 2026-09-27 neutral vector ink (#339)

Art PDFs re-rendered with DeviceGray neutrals: both 600-DPI art diffs had
**zero changed pixels**. That commit wrote its diffs over
`collab-{off,on}-art.diff.png`, replacing the 2026-09-04 migration diffs the
table above describes; those were restored from git history. A zero-change
diff is just the faded page, so #339's renders were byte-identical to the
`*-art-backing.diff.png` files above and are not kept separately.

## 2026-09-27 quiet zone agrees with the layer box (#359 review)

The barcode backing now fills the layer's own box along the scan direction
(`quietModulesFor`: 8X for UPC-A/EAN-13) instead of GS1's 9X/11X, so hit
testing, snapping and the printed backing agree. All four collab PDF goldens
have **zero changed pixels**. Over a dark full-page flood (the case the
backing exists for) each art PDF changes 5,844 px, bbox 4353,1855,319,1011:
one module off each end of the backing, as `collab-{off,on}-art-quiet.diff.png`
shows. Bars and digits do not move, and the backed UPC still decodes
(`tests/qr-print-decode.test.ts`). Custom Code 128 layers now reserve a 10X
quiet zone in their box, which moves their bars 10X in from the anchor.

## 2026-10-10 printer boxes and Producer

`collab-{off,on}-{art,mask}-boxes.diff.png` compare the four PDF plates from
`main` (54c6997) with the plates that declare a TrimBox (the 8 x 5in die inside
the bleed, written as `layout.ts`'s `ART` box), a BleedBox (the full page) and
a `Label Lab <version>` Producer (the app was renamed Captiva on 2026-12-11; the
Producer now reads `Captiva <version>`).
All four have **zero changed pixels** at 600 DPI; both PSDs are byte-identical.
The goldens test pins the version (`vi.mock` of `package.json`), so a release
bump does not move the PDF digests.

## 2026-11-12 ligature-free faces for letter-spaced text (#776)

`collab-{off,on}-{art,mask}-tracked-faces.diff.png` (2026-11-12, #776) compare
the four PDF fixtures before and after letter-spaced runs began drawing from a
second, ligature-free embed of each face. 0 px changed on all four: Poppins has
no ligatures, so only the font objects in the file grew.
