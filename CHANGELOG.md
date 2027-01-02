# Changelog

User-facing changes to the Label Lab desktop application are recorded here.
Merged changes collect under [Unreleased] until a release is cut, which renames
that section to the new version (see .agents/release-steward.md).

## [0.1.133] - 2027-01-02

**Before switching versions:** Keep copies of your original `.label` and `.master` files and approved proof ZIPs. Open and save an existing approved label in 0.1.133 to protect its approval. Version 0.1.132 refuses the protected file rather than losing the approval, but can still remove approvals when resaving older copies. Unapproved labels keep their existing format.

### Masters and labels
- Use **Edit Master…** to change shared defaults, layer positions and variants without copying private label content or switching the label's active variant. Renaming a layer on a label changes only that label.
- See which master, variant or label supplied each property. Reset individual overrides or review exactly which edits to share. Artwork and fonts require their own selection.
- Before saving a master, compare the effect on open tabs, recent labels or files in a folder, including private edits, fonts and artwork. Review missing assets, broken links, text fit and print warnings without rewriting labels.
- Search **Master Library** by name or ID, preview variants, compare revisions with linked zoom and wipe, restore an earlier save or make an independent copy. Open labels can review and apply updates without losing private edits.
- Scan a folder for outdated paths, duplicate IDs and missing files. Repair a link or damaged master in a new copy. Replacing a different master shows both IDs first, and saves reject new broken references and damaged assets.
- Copy layers between labels with artwork and fonts, or share an editable ZIP with a private master. Open the ZIP directly without changing the original project.

### Print and proof
- Open **Print Preflight** to find the affected layer, preview fixes and apply them to the current label. Check bleed, resolution, text size, line fit, missing font weights, code spacing, contrast, overlapping artwork and suspicious links.
- Verify barcode and QR values in the exported PDF at 300 and 600 dpi before approval. A solid QR background protects the clear border. **Older versions may ignore this background; use the approved PDF for reprints.**
- Save the approved PDFs and settings with the label. Compare the current print with the proof using linked zoom, pan, wipe or highlighted differences. Inspect White Ink separately, including a separate mask PDF, and individual process plates where supported.
- Send a proof ZIP with print specifications, revision, scan results and reviewed recommendations. Batch-export tabs or folders, optionally limiting output to approved artwork. Retry failures without rebuilding successful PDFs or changing filenames.
- Enlarged Photoshop White Ink masks retain sharp edges. Older custom QR codes without an explicit correction level keep medium correction.

### Editing and preview
- Align layers to each other or to the trim and undo the alignment in one step. Nudge by 0.1 pt, hold Shift to constrain movement or resizing, and use Alt or Option to bypass snapping. Pinching on a resize handle no longer changes the artwork.
- Set the first text baseline or line spacing, widen a box to fit, and separate crowded lines. Halfway values round away from zero when typing, dragging or resizing. Barcode module widths retain four decimal places in points.
- Small and rotated text in Linux previews now follows the approved label and White Ink layout more closely, instead of stretching as character widths round to whole pixels.
- Revisit earlier edits through **Edit history**. Undo and Redo restore artwork, label edits and the save destination when switching masters.
- Navigate tabs with the keyboard, search commands by shortcut and turn off single-key shortcuts in **Settings → Keyboard**. The preview status bar keeps its familiar controls, with clearer focus and shortcut hints that follow your settings.
- Tab selection, artwork slots, checkboxes and field errors are easier to see in both themes. Dialog controls fit smaller screens, respect reduced motion and keep keyboard focus with the task.
- Preview and Can views recover after backgrounding, display changes and graphics resets. Opening large artwork, switching tabs and working in 3D use less temporary memory without reducing export resolution. Rendered view no longer triggers a resize loop.

### Saving and recovery
- Follow artwork imports by filename and stage. Saving, approving a proof and exporting wait for all artwork, including a newly opened master's background and mask. Late loads no longer replace another document's artwork, and opening the wrong file type explains how to proceed without leaving an empty tab.
- A damaged draft no longer blocks other tabs from recovering. Captiva checks the original label's contents and timestamp before reconnecting a recovered tab. If it cannot verify the original, Save asks for a destination.
- Competing saves no longer silently replace one another. Resume an interrupted save without removing lock files, or choose **Save As** when another writer is active.
- Desktop saves and PDF, PSD, Illustrator and ZIP exports finish writing each file before replacing the original. Outside a batch, if only part of an art/mask pair saves, export both again.
- Updated Linux desktop dependencies to address D-Bus crashes and hangs.

## [0.1.132] - 2026-12-22

### Fixed
- Captiva releases large cached preview layers while in the background and redraws artwork after a long absence or graphics reset, so textures don’t stay blank.

## [0.1.131] - 2026-12-22

### Fixed
- Tabs and window titles now show the filename after opening or saving a label, including **Save Label As…**. Before the first save, they use the Name layer if filled in.
- Text outlines stay rounded when you select or edit text on the label.

## [0.1.130] - 2026-12-21

### Added
- Edit text, move and resize layers directly in Rendered and Can views. Drag empty space or hold Space while dragging to orbit. Editing any can in a four-pack updates all four.

### Fixed
- Selecting or editing text in Mask keeps the blue and white plate colors, even when the comparison divider crosses the text.
- Editable text in newly exported PSDs now opens in PhotoCraft with the intended fills instead of heavy black lettering.

## [0.1.129] - 2026-12-20

### Added
- **File → Export → Export Illustrator (.ai)** saves one PDF-compatible file with outlined type and keylines, embedded images and overprinting White Ink. Use **Export Illustrator (.ai) As…** to choose a different destination. Illustrator open and re-save checks are pending.
- **Help → Captiva Guide** opens the searchable operator guide in your browser.

### Fixed
- **File → Open Recent** now shows enough of each folder path to tell apart labels with the same filename, including labels in matching parent folders.
- Fixed a macOS export failure that stopped Illustrator files with an uploaded white-ink mask from reaching the Save dialog.
- The empty Layers list now uses the selected language.
- `generate --check` now rejects QR values that are too long for the selected error correction level, before building any files.

### Security
- Captiva now allows WebAssembly compilation for Illustrator keyline export. JavaScript evaluation from text and remote scripts remain blocked.

## [0.1.128] - 2026-12-19

### Changed
- **Update available**, download progress and **Restart to finish** now appear at the top right of the window.
- **QR destination** now separates fixed links from links generated from a text field. Preview the URL, see when it uses placeholder text, and open the link before printing.

### Fixed
- If an update download link expires, **Try again** checks for a fresh link without making you quit and reopen Captiva.

## [0.1.127] - 2026-12-19

### Added
- **Layer shortcuts:** rename a layer with **⌘R**, hide or show the selection with **⇧⌘H**, and lock or unlock it with **⇧⌘L**. Use Ctrl instead of Command on Windows.
- Press **⌘D** (Ctrl+D on Windows), or choose **Duplicate** from a layer's right-click menu, to make an independently editable copy of text, artwork, a mask, a barcode or a QR code.
- **Add layer → Mask** places a transparent PNG, WebP or SVG over part of the label. Reveal metallic stock or add white ink without changing the artwork. Move, resize, invert, duplicate and stack masks alongside the full-page Metallic mask.

### Changed
- **Rendered and Can** keep your artwork visible while 3D loads, then sharpen the artwork and foil together. Hover or focus either control to start preparing the view. Switch back from Label or Mask within 30 seconds to reuse an unchanged preview.
- Captiva prepares frequently used views while idle and saves up to eight recent previews locally for reuse. These preview changes don't affect print exports.
- Edit **Style** directly on the label with the **T** button or a double-click. Type to filter suggestions, pick one with the arrow keys and Enter, or keep your own wording. Frequent picks come first, with the most recent first in a tie. This order stays on your device and doesn't change the master.
- **Layer properties** pairs related settings and hides unused heading scale on plain text. **Position** puts X, Y, Anchor, Rotate and Bind on one line when space allows.
- Click the **sliders** to rename, hide, lock or remove a layer and edit its settings. Hover for the layer name, or select several layers to see their count.
- **Rendered** lights the label from the front and slightly below. Tilt the label or turn **Lighting** in the single-can and four-pack previews to see highlights move across metallic details.
- **Document recovery** now shows each filename and recovery time in a compact, centered dialog. Press Enter to restore, choose Later to keep the copies for next launch, or confirm before discarding them.
- The Metallic mask row, metallic fill and stroke controls, and white ink toggle share a stacked-plate icon. The larger metallic controls use a solid icon when on and a dimmed one when off, without a gray box.

### Fixed
- Detaching or deleting a guide after a label fails to load now reports the failure instead of saying it is still loading. The guide and its layers stay unchanged until loading succeeds.
- **Numbers on the label accept a decimal comma.** `5,8` saves and prints as typed; arrow steps keep its comma and precision and respect the limits.

## [0.1.126] - 2026-12-17

### Added
- **Choose HEX or CMYK** in the fill and stroke pickers. Enter four ink percentages for exact text and vector colours. **Settings → Output → PDF colors → CMYK** also converts images, textures and hex colours while keeping White Ink separate. Leave **Original** selected for existing output.
- **Use your printer’s ICC profile.** Import a CMYK `.icc` or `.icm` in Output settings to convert RGB artwork for your press and embed the profile in print and artwork PDFs. The separate mask stays unchanged.
- **Proof colors** in the preview toolbar compares your artwork with a simulation of the selected printer profile. It leaves the label, White Ink mask and exports unchanged.

### Changed
- **Icons drawn for label printing.** The white ink toggle, the Metallic mask and Background rows, and the one-can and four-pack buttons have their own icons, and every icon is drawn with a lighter line. On the recovery bar, Discard is a trash button (hover for its name) and Restore is green.
- In **Position**, hover a guide to preview the nearest edge or centre under your pointer. Click to anchor, choose another alignment icon, or fine-tune with the arrow keys after anchoring. Custom guides save with the layers anchored to them. Moving a guide moves those layers together; removing it leaves them in place.
- **The desktop inspector floats beside the selected layer.** The stroke ring previews outline thickness; hover to read its width. Fill and stroke pickers put the colour field and hue slider first, with a live colour preview and saved swatches above the print settings. The metallic button switches the fill plate in one click. Open Position or layer settings directly. Hover over a changed setting to reset it or a layer row to lock it. The toolbar follows your selection without shrinking the preview.
- Click the **sliders** to rename, hide, lock or remove a layer and edit its settings. Hover for the layer name, or select several layers to see their count. **Position** keeps coordinates, guides, rotation and binding together. Visibility and lock changes no longer add reset arrows.
- **Edit text and numbers directly on the label.** In Label, Mask and Compare, click selected text again or press Enter on the canvas or selected layer row. Change font and size while typing, then click another text layer to continue there. Numbers select just the value, leaving the suffix intact. Code and choice fields remain available in the inspector.
- **Find a layer without selecting it.** Hover over a row to outline the layer on the label, or point at the artwork to highlight the matching row. The same neutral outline stays in place as you click, with resize handles that stay centered and the same size at every zoom.
- **Rename a layer and its matching placeholder together.** Choose **Customize placeholder** only when you need different text. Existing custom hints stay separate.
- Updated the libraries that handle file dialogs, drag and drop, and translations. Label files and export formats are unchanged.
- **No visible change to labels.** Font handling was reorganized so labels can later be rendered outside the app.

### Fixed
- **The floating toolbar shows warnings for what it holds.** A too-narrow barcode Module width and an invalid number value now appear under the toolbar, and controls the selected layers differ on show the ≠ mark above the colour swatches and metallic button.
- **Editing on the label is steadier.** A press beside a number or choice value no longer drops the cursor, so Backspace can't remove the layer; Delete and the arrow keys leave the layer alone while you edit it. Undo during text editing shows on the label and is not typed back in. The text toolbar moves off text that grows under it, and otherwise holds still, also while you use its Size or Font. Tab moves from Size to the next toolbar button. Bold or white ink on part of a line stays selected on older macOS.
- **Number steps keep their decimals.** Arrow keys on the label step 5.0 to 6.0 and stop at a fractional limit. Confirming an IME candidate with Enter no longer ends the edit.
- **Undo and layer changes during an edit on the label.** Re-choosing the current font, or undoing mid-edit, no longer merges your next typing into the previous undo step. Switching a layer to text while its value is being edited no longer breaks the preview.
- **Clearer screen reader names.** The Layers lock button is named Lock, with its on or off state announced separately. Position and layer settings buttons announce only whether their panel is open.
- **The floating inspector holds still while you use it,** also when the window has a fractional size. The layer outline no longer sticks when Settings opens over a hovered row.
- **Dragged guides land on whole output pixels.** A guide you drag or add saves a clean position (0.12 pt steps at 600 DPI) instead of pointer noise. Arrow keys still move a guide by exactly 1 pt (Shift: 10 pt).
- **Guide badges name the line they follow.** The position guide that sets X now reads "Vertical guide" and the one that sets Y "Horizontal guide", in its reset badge and mixed mark, matching the guide picker.
- **Show and Lock reset by clicking back.** Returning either to the master's value now also clears a variant's change to it, so no leftover change remains.
- **Labels with guide anchors generate again.** `npm run generate` no longer refuses a label whose anchor switches between a built-in guide and a guide-and-edge choice.
- **Guide rows act only on anchored layers.** With several layers selected, Reset offset leaves layers without a guide in place, and matching a differing guide anchors each layer to it without moving it.
- **Removing a layer keeps its neighbours in place.** A layer bound to a layer a variant adds no longer shifts by its own width when that layer is removed.
- **Saved variants clear a guide cleanly.** Clearing a guide on a layer a variant adds no longer leaves a value that made later removals, unbinds or detaches fail.
- **Custom guides stay one guide.** Layers anchored to the same custom guide keep moving together after a bleed change, and a moved guide stays where you put it once its last layer is removed.
- **Holding an arrow on a guide is one undo step.** It works like nudging a layer. ⌘ and Ctrl shortcuts reach the app while the guide picker is open, and pinching over it no longer zooms the whole page.
- **Locked layers stay put.** A custom guide that a locked layer is anchored to no longer moves.
- **Re-picking a layer's current guide changes nothing.** No reset badge appears. Save Master names a promoted guide the way the inspector does, and the past-the-edge warning ignores a guide you are only previewing.
- The toolbar’s stroke preview stays centered as you adjust the width.
- Style, ABV and other single-line fields keep their floating controls while you edit them on the label. You can open Style suggestions without reselecting the layer.
- Text keeps its outline while you edit it on the label, including Style and ABV.
- Using the keyboard to format selected words keeps focus on the toolbar button so you can press it again or Tab to the next control.
- **Active text formatting is easier to see.** Larger icons stay highlighted even under the pointer. Using the floating toolbar no longer selects the artwork underneath or shifts the label.
- **Wrapped text keeps its wrapping and outline while you edit it on the label.** Double-click or double-tap a paragraph to place the caret where you pointed, even in rotated text.
- **Opening a label protects edits made while it loads.** Open stops rather than replacing new work. In the browser, picking the same file again while it loads focuses the first tab.
- **Safer saves.** Desktop Save Master checks for changes to remembered files. Browser write failures now show an error instead of looking like a cancelled picker.
- **Save Master accepts related changes together.** You can promote changes to a layer and a layer bound to it in one save.
- Hidden number and code fields no longer block export. Their values are checked again when you show them.
- Text fields added by a variant now remember new suggestions.
- **Exported colours and spacing match the preview.** Tinting one copy of an image leaves other copies alone. Enlarged PSD headers keep their intended letter spacing.
- **Editing controls keep the right selection.** Dragging a layer selects it, Settings keeps focus while you type, Escape cancels a zoom edit, and Up Arrow starts at the last suggestion.
- **The red dot on a layer with a problem is round.** In the Layers list the dot could draw one pixel taller than it was wide. It is now the same width and height on standard and Retina displays.
- **Tagged artwork prints the way it previews.** With a printer profile, CMYK PDFs convert PNG and JPEG art from its embedded colour profile (Display P3, Adobe RGB) instead of treating it as sRGB. JPEGs marked as stored RGB are no longer read as YCbCr.
- **Switching HEX and CMYK on several layers keeps each layer's colour.** Each selected layer converts its own fill or stroke, and strokes that were off stay off.
- **Typing cmyk(…) in the HEX box keeps focus.** The cursor moves to the cyan field instead of leaving the field, so Backspace no longer deletes the selected layer.
- **Printer profiles with padding after the profile now import.** Files that other colour tools accept are no longer rejected, and the PDF embeds just the profile.
- A printer profile over 32 MB now says it is too large instead of asking you to choose the file again.
- **Smaller mask PDFs.** The separate mask no longer carries an unused copy of each image layer's artwork.
- CMYK export handles large JPEG photos up to about 80 megapixels instead of failing at about 40.
- CMYK percentages accept a decimal comma, as typed on phones set to comma locales, and a rejected entry no longer reappears when the colour returns.
- **Steadier print color previews.** A preview whose artwork cannot load no longer spins forever, and switching tabs keeps the converted colors.
- **No colour cast in near-black colours without a printer profile.** Above 99% black, CMYK images and HEX colours print black alone; total ink stays at or below 300%.
- **Smaller CMYK PDFs with photos.** JPEG images stay JPEG in CMYK output, recompressed as CMYK at about their original quality, instead of uncompressed samples about 8 times larger. Like any JPEG save, this is lossy; PNG images keep exact samples.
- Turning a stroke back on uses the format its picker shows: a CMYK stroke returns as 100% K instead of HEX black.

## [0.1.125] - 2026-12-12

### Changed
- **Opening the 3D view again is faster.** Going back to the 3D view with no edits since you left it shows the label at once, without the "rendering…" wait to redraw the art and the white-ink mask.
- **Switching back to a tab is instant.** The two tabs you were on most recently keep their label preview ready, so going back to either shows it straight away, without the "rendering label…" spinner. A tab you left longer ago still redraws when you return to it.

### Fixed
- **Quitting during an export no longer loses your edits or the file.** If you quit while a PDF or PSD is exporting and then change the label, Captiva now asks you to save when the export ends instead of closing without asking. Closing the tab that started the export no longer lets the quit go ahead before the file is fully written.
- **Delete says why it waits just after a tab switch.** For a moment after you switch tabs, deleting a layer another layer is bound to, or deleting a variant whose layers others are bound to, now shows "Still loading." Before, deleting the layer did nothing with no message, and Delete Variant showed a raw "Cannot remove … without the position of bound layer …" error.

## [0.1.124] - 2026-12-11

### Changed
- **Label Lab is now Captiva.** The new name shows in the window title, menus, messages, the installed app, the PDF Producer and the guide. Your files, masters library, recent files and settings carry over unchanged. On Windows the update installs Captiva beside the old copy: afterwards, uninstall **Label Lab** in Settings › Apps and leave "Delete the application data" unticked, because Captiva shares that data.

### Fixed
- **A layer you add is saved with the label.** Add layer now puts the new layer in the `.label`, so Save keeps it. Before, it went into the master, and reopening the label showed "Label overrides unknown layer …; skipped." and "1 value benched", without the layer. While you're switched to a variant, Add layer still adds to that variant.

## [0.1.123] - 2026-12-10

### Added
- **Tab moves to the next layer's field.** In the inspector, Tab in a text, barcode or QR layer's box selects the next layer down the Layers list that has one of those boxes and puts the cursor there. Hidden layers and images are passed over; a box with a choice list keeps what you typed and closes its list; from the last box Tab moves focus as before. Shift+Tab still reaches the text toolbar.

### Changed
- **Stroke width follows your unit.** The Stroke **Width** field now shows and takes inches, millimetres, points or pixels, whichever you picked in the ruler corner or View → Units, like the other length fields. The default stroke reads 0.635 mm or 1.8 pt. Saved labels keep the same stroke weight. With pixels picked, the field counts pixels at the PSD resolution, as the rulers do.
- **Guides stop at the label, and the white-ink divider is easy to find.** Margin and centre guides now end at the label's edge instead of crossing the grey around it; guides you drag from a ruler still cross the whole preview. The white-ink comparison divider has a larger dark grip with arrows that stands out on light and dark art, and shows its name on hover.

### Security
- **Patched libraries in the desktop app.** Updated the built-in cookie, JSON and web-address libraries to versions that fix a repeatable cookie nonce (RUSTSEC-2026-0594), three JSON parsing flaws including a stack overflow on untrusted input (RUSTSEC-2026-0649, RUSTSEC-2026-0650, RUSTSEC-2026-0659) and a stack overflow on nested `blob:` addresses (RUSTSEC-2026-0592). No visible change.

## [0.1.122] - 2026-11-21

### Added
- **Use any font on a text layer.** The Font list now has **Import Font…**: pick one to three `.ttf` or `.otf` files of one family, and their weights fill the regular, semibold and bold faces by nearest weight (one Bold file fills all three). For a word the bundled fonts can't print, such as "RỒNG" in Poppins, import a build of the typeface that has those letters. A font whose licence forbids embedding, or that is bitmap-only, is refused with a message.
- **Installed fonts on desktop.** In the desktop app the Font list also shows a **System Fonts** group of the fonts installed on your computer, and you can type to search it. Each name in the list is shown in its own font. Fonts macOS keeps for itself (names starting with "."), and fonts without the letters A to Z (such as the Noto Sans fonts macOS installs for other scripts), are not listed. Picking one imports it into the file, just like Import Font…. Font collections (`.ttc`) are not listed.
- **Fonts travel inside the file.** An imported font is saved in the `.master` or `.label`, so the label previews and exports the same on desktop, in the browser, on a phone and on another computer that doesn't have the font. A `.label` carries every font it draws with, its master's included. A font no layer uses is left out at the next save. Export PDF embeds the font, PSD type layers name it (the text stays live in Photoshop where the font is installed), and `npm run generate` uses the fonts the master or label carries. A file whose font is damaged is refused on open. Older versions of Label Lab can't open a file that uses an imported font.

### Changed
- **"Cannot print" names the font as you'd pick it.** When a character can't be exported, the message now says "in Poppins Bold" rather than "in Poppins-Bold".
- **Translation library update, no visible change.** i18next 27 and react-i18next 18; the app's text and languages behave as before.

### Fixed
- **Crash recovery keeps the right artwork with your edits.** If saving replacement artwork to recovery storage fails, a later snapshot no longer restores the newest text with an older image.

## [0.1.121] - 2026-11-13

### Added
- **Layer actions by finger.** On a phone or tablet, press and hold a layer in the Layers list for its menu: Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master and Remove. Rename opens the name box. Drag a layer by the grip at the end of its row to reorder it; the rest of the row scrolls the list. On a phone, Layers now takes most of the screen's width, so long names show.
- **Select several layers by finger.** Choose **Select** in a layer's menu, then tap layers to add them to the selection or take them out; Layers stays open. It ends when nothing is selected, when Layers closes, or when you tap the label or add a layer.
- **Pan and zoom the label with your fingers.** On a phone or tablet, drag with one finger where there is no layer to move around the label, and pinch with two to zoom. The page no longer scrolls or zooms instead. Pinching with a second finger during a layer drag puts the layer back; a second finger that only brushes the screen leaves the drag alone.
- **Double-tap to type on the label.** Double-tapping a text layer edits it in place, as a double-click does.
- **Label Lab fits a phone.** On a phone's browser the editor keeps the same Layers list, preview, toolbar and inspector. Layers slides in from the side and closes when you pick or add a layer, or press Escape; the inspector opens from the bottom with the label above it, shorter on a short screen so the label stays in view; the menus sit under one ☰ button; Undo and Redo get their own buttons; and notifications drop from the top, below the header's buttons, so they don't cover the inspector; an open menu shows above them.
- **Bigger controls on phones and tablets.** Buttons, menu rows, list options, suggestions and checkbox rows are finger-sized, and text fields use 16-pixel text.
- **Label Lab on the web.** The editor is published at energ.ee/art-files/app/ with each release.
- **Edit several layers at once.** With several layers selected, a change in the inspector now applies to every selected layer that has that control: power, lock, position and colour to all of them, and Typography, Image, Barcode or QR settings when they are all that kind. The header shows the count ("3 layers"), and each change is one undo step. Before, the inspector changed only the last layer you picked. A typed X or Y gives every layer the same value, so layers on the same guide line up. The name, content, bindings and Template field settings are hidden until you select one layer.
- **See where selected layers differ.** A **≠** beside a control means the selected layers don't share that value. Click it to give them all the value shown.

### Changed
- **Settings is a page, not a dialog.** Settings (`⌘,`) now takes the main area, with its groups listed in the sidebar where the Layers list was. Back, Esc or `⌘,` again returns to the label.
- **Two-file export is now "Export as".** The switch became a choice between **One file** and **Art + mask**, so both outcomes are named. Your setting carries over.
- **Menus without icons.** The File, Edit, Layer and View menus now show only the name and shortcut of each row, in the Mac menu bar and in the browser.
- **Prompts are bars under the title bar, not boxes in the middle of the window.** Closing a label with unsaved changes, quitting with unsaved labels, and opening a label made with a different master each ask in a bar across the top, with the rest of the window dimmed until you answer. "Recover unsaved work?" and the update messages are bars under the tabs that block nothing: you can keep working and answer when you like.
- **A quieter Layers list.** The list no longer marks which layers a label changed from its master, and the Changed filter is gone: the list is for building the label, and the Save Master review still lists what changed. Each row is its name, an eye, and a lock only when the layer is locked (click it to unlock). The trash column is gone, so long names have more room.
- **Right-click a layer for everything you can do to it.** The menu now holds Rename, Hide, Lock, Bring Forward, Send Backward, Reset to Master and Remove, with their shortcuts. It selects the row first and acts on the whole selection. Reset to Master puts a layer's position, type and colour back and keeps what you typed into it.
- **Remove moved to the inspector header,** beside Show and Lock, where one button acts on every selected layer. The header's power icon is now the same eye the list uses. Delete and Backspace still remove.
- **Reset appears when you point at a field.** The dots beside changed fields are gone, along with the gap that was kept for them. Point at a field this label changed, or tab into it, and a reset arrow appears.
- **Power and lock on a selected Layers row act on the whole selection.** Clicking either on one of several selected rows, or Lock in its right-click menu, now changes all of them, as drag, reorder and Delete already did.
- **Horizontal guide buttons match Vertical guide.** Left and right are now arrows pointing at a line, like top and bottom.

### Fixed
- **Open Label and Open Master on a phone or tablet.** On a touch screen they no longer ask the file picker to show only labels or masters. A file that isn't one is refused with a message, and your work stays as it was. A file far too big to be a label or master, such as a video, is refused at once with a message instead of freezing the page.
- **Reset buttons you can see and tap.** On a phone or tablet, the reset beside a changed field always shows and is big enough for a finger, beside the field rather than over it. X and Y, and the other paired fields, sit one per row there to make room.
- **The inspector scrolls from anywhere.** On a phone or tablet, a finger that starts on a field's name scrolls the inspector instead of changing the value. Type the value instead.
- **Finger-sized close buttons.** A guide's remove button now shows in the ruler on a phone or tablet, and the active tab's close button, notification buttons and a library master's remove button are big enough for a finger. A tap on another tab always switches to it.
- **Layers keeps the keyboard on a phone.** While Layers is open over the editor, Tab and screen readers stay in it instead of reaching the controls it covers.
- **100% shows the whole label.** In a short window, or on a phone held sideways, the bottom of the label was cut off at 100% until you zoomed or panned. The 3D views frame the same way.
- **A finger moves a small layer.** Dragging a small selected layer with a finger resized it instead of moving it. A finger inside a layer now moves it, and a touch just outside a corner or edge resizes it, unless another layer lies under the finger (then use the size fields, or zoom in).
- **Quieter developer console, no visible change.** Selecting a layer no longer logs a React missing-key warning from the inspector's Position section. The app behaves exactly as before.
- **Accented text pasted from a file name now exports.** Text copied from a macOS file name stores "é" as a plain letter plus a separate accent mark. It looked right in the preview, but Poppins refused to export it and named a character you could not see, and Barlow Condensed printed the accent to the right of its letter. The accent is now joined to its letter, as a keyboard types it, so the text prints as previewed and gives the same QR link and export file name either way.

## [0.1.120] - 2026-11-12

### Fixed
- **Export PDF uses less memory with a metallic mask.** The mask is handed to the export instead of being copied, which saves about 60 MB for a full-size mask while the file builds.
- **Letter-spaced text prints at the width the layout shows.** In Barlow Condensed, text with Letter spacing and an fi, fl, ffi or ffl ("office", "Unfiltered") printed narrower than the preview, so a right-aligned line stopped short of its edge and a run after it started late. Letter-spaced text now prints each letter separately, as the preview draws it.
- **Minimum height reads right after accented text.** Once a text with an accented letter (such as "Olé") had been measured, the plain letter stopped counting for the rest of the session, so Minimum height read too tall and text could be sized below the minimum you asked for.
- **Smoother typing into fields that feed the QR.** The preview keeps the last QR while you type and updates it when you pause. Exports always use what you typed.
- **Labels with two QR codes no longer slow down every edit.** With two QR layers holding different values, both codes were rebuilt on every keystroke, nudge and drag step. Each is now built once and reused until its value or style changes.
- **Replaced images are released.** An image you replaced is freed once undo and redo can no longer reach it, instead of staying in memory until the tab closes.
- **Resizing an SVG layer no longer builds up memory.** Only the last few sizes stay cached instead of every size the drag passed through.
- **Hidden tabs use less memory.** A tab you are not looking at no longer holds its rendered preview.
- **Faster tab switching.** Going back to the last tab you were on shows the label straight away, and any other tab no longer waits before it starts rendering.
- **Smoother edits in the Can view.** Each edit now redoes only what changed: the can's shaders stay built, and foil and corner shapes are kept unless they changed, so typing with the can in view pauses less.
- **Less work returning to the Can view.** The can model and studio lighting are read once per session instead of every time you switch to the Can view.
- **The Can view stops drawing when nothing moves.** A can left at 100%, or zoomed all the way in or out, could keep redrawing at full frame rate while idle, costing GPU and battery.
- **Saving no longer erases changes made elsewhere.** On desktop, if a `.master` or `.label` changed after you opened it, in another tab or another app, Save now stops and offers Save As, Overwrite or Cancel. Before, the file was overwritten without warning.
- **A newer Save can no longer be replaced by an older one.** Saves of a label or master now run one at a time, so a Save made while another is writing keeps your latest edits on disk, even if you close the tab right after.
- **Opening a label during a Save keeps it tied to its own file.** If a label opened into the tab while the Save dialog was up, finishing the Save used to point the tab at the file just saved, so the next ⌘S wrote to the wrong file.
- **A label that just opened stays open.** A second file opening at that same moment could land in its tab and replace it. It now gets its own tab.
- **A master opened during Save Master no longer reads as unsaved.** The finishing save used to compare the new master against the old one, so it showed changes it didn't have and prompted on close.
- **The browser no longer opens one file in two tabs.** Picking a label a tab already has focuses that tab, as the desktop app does, instead of letting the two tabs overwrite each other.
- **Work you discard on quit stays discarded.** Quitting now waits for the tab's recovery copy to be deleted, so the next launch doesn't offer it back.
- **Escape no longer interrupts the close prompt's Save.** It used to dismiss the prompt and cancel a quit while the Save carried on and closed the tab anyway.
- **Opening a label keeps its own art.** A texture, mask or image still loading in a fresh tab no longer replaces the art of a label opened into that tab, and saving no longer writes the wrong art into the file.
- **The last file dropped stays.** Dropping a second texture or mask while the first is still loading keeps the second, and the well's X now stops a file that is still loading.
- **A master's art no longer lands over yours.** While a master's texture or mask loads, art you drop keeps the slot, and switching to another master drops the first one's art instead of saving it under the new master.
- **Old labels keep the master's images at launch.** A v1 label opened by launching the app no longer loses the master's template images.
- **Changing Bleed during an export no longer tears the file.** A PDF or PSD now builds at the Bleed and PSD resolution it started with, so the file matches a normal export of those settings. Before, a change mid-export could write a print PDF whose page, trim box and art disagreed, or stop a PSD with an error. The Saved toast is held back, as it is after an edit, because the file no longer matches Settings.
- **Export again from a background tab uses the current Settings.** A PSD exported from a tab that was hidden while Bleed or PSD resolution changed came out at the old size with a composite of the new one.
- **Browser downloads keep their file until they have started.** A plain download's link now lasts a minute on its own, instead of ending at the next save, which could cut a large download short, or never ending if its tab had closed during the export.
- **A PSD built without its worker keeps its Bleed and resolution.** If the background build fails to start, the build on the main thread now uses the export's settings too.
- **Discard All stays discarded.** Work you discard while quitting is no longer saved for recovery by a snapshot that was about to run, so the next launch won't offer it back.
- **Quitting waits for a running export.** Quit, Dock Quit and Restart Now now hold until the PDF or PSD finishes, then close by themselves. Before, the export was lost or the print file could be left cut off. If the export fails, the app stays open so you can read the error.
- **View settings stay put across tabs.** The unit, rulers, guides, Lighting angle and More rows are now one set for every tab, so a change in one tab shows in the others and another tab can no longer undo it at the next launch.
- **Two browser windows no longer undo each other's settings.** Bleed, DPI and the other Document Settings follow a change made in another window, and a swatch saved in one window is kept when the other saves one.
- **Menu shortcuts can't reach the tab you just left.** A shortcut pressed right after switching tabs, such as ⌘W, no longer acts on the tab that was just hidden.
- **Full screen spacing settles correctly on macOS.** Entering or leaving full screen no longer risks leaving the room for the window buttons wrong until the next resize.
- **Dragging no longer erases what lands mid-drag.** An image that finished loading, a Save Master or a master switch arriving during a drag or resize used to vanish on the next move. It now stays, and the rest of the drag is its own undo step.
- **⌘Z during a drag no longer costs the edit before it.** Pressing Esc after ⌘Z mid-drag used to undo your previous edit too.
- **Late changes keep their own undo step.** A master switch, Save Master or loaded image landing right after an edit no longer folds into that edit, so ⌘Z takes back one or the other. The edit straight after a drag no longer folds into the drag either.
- **Removing a layer right after a tab switch.** Removing a layer others bind to no longer shows a raw error while the tab's preview is loading. Wait for the preview, then remove it.
- **Crash recovery brings back master edits.** A layer or variant added to the master before a crash now returns with the restored tab, still marked unsaved, instead of going missing with its value set aside.
- **No stall after typing on a label with large art.** The recovery copy now stores artwork once, when it changes, instead of re-zipping and rewriting it on every pause in your edits.
- **Screen readers announce a master that fails to open.** The "Could not open master" message under the master picker used to appear without being read out. It is now announced like the picker's other notes.
- **Image well messages are fully translated.** In Spanish, French, German and Portuguese, the note after removing an image ended in English ("brings it back"), and the wrong-file message joined the accepted file types with an English "or". Both now follow the app's language.
- **Choice fields work with a screen reader.** A field that offers choices, or a barcode's Code field with tiers, now announces the option you arrow to before Enter commits it, names its list after the field instead of an internal id, and reads its error message with the field.
- **Ctrl+K and Ctrl+B work with Caps Lock on.** On Windows and Linux, the command palette and the Layers sidebar shortcuts did nothing while Caps Lock was on.
- **The preview toolbar no longer runs under the inspector.** With a layer selected, the right end of the toolbar under the preview sat behind the inspector, which hid the update button and, in a narrow window, part of the Can view's sliders. The toolbar now stops at the inspector's edge and scrolls sideways when the window is too narrow to show it all.
- **Changing Bleed keeps the texture under the label.** After a Bleed change in Settings, the preview and the Can view kept the texture and mask at the old page size until your next edit, leaving a bare strip along the right and bottom edges. They now refit straight away. Exports were always correct.

### Changed
- **PDF export no longer freezes the app.** PDFs now build in the background, as PSDs do, so the window stays responsive during an export. The exported file is unchanged.
- **Print PSD export holds up the app less.** Each image now decodes once instead of twice, and the images move to the background build instead of being copied. If the background build dies partway, which should be rare, the export now fails with an error instead of finishing on the main thread. The exported file is unchanged.
- **Exports read only the fonts a label uses.** An export used to parse every bundled family to measure text. It now parses the label's own families, and the exported file is unchanged.
- **White Ink for transparent art builds faster.** The plate's solid colour under art with alpha is now laid down in large blocks instead of one byte at a time. The exported file is unchanged.
- **Smoother zoom and pan.** Zooming and panning the preview no longer redraws the whole editor on every wheel tick and pointer move. The preview, rulers and zoom readout follow the gesture directly; label sharpness catches up a moment after it stops. Moving the pointer over the preview now redraws only the ruler markers. Resizing a layer and dragging a guide no longer re-measure every layer on each pointer move.
- **Guides stay put when the rulers toggle.** Showing or hiding the rulers no longer leaves guides off the label until the next zoom.
- **Export Artwork PDF is now Export Label PDF.** With Two-file export on, the File menu and the command palette name the plate "Label", as the View menu and the preview toolbar already do.

## [0.1.119] - 2026-11-12

### Fixed
- **Opening a label keeps its own art.** A texture, mask or image still loading in a fresh tab no longer replaces the art of a label opened into that tab, and saving no longer writes the wrong art into the file.
- **Saving from inside a field keeps what you typed.** ⌘S, ⌘E, ⌘W, the menus and closing the window now commit the text in a Style, layer name, variant name or hex box first. Before, the file could keep the old value while the field showed the new one, or the tab could close with no prompt.

### Changed
- **Master picker lines up with the tabs.** On macOS the Master select now sits level with the document tabs beside it.
- **Add layer is no longer pink.** The button and its menu of layer kinds now match the Changed filter next to it.
- **A tighter inspector.** X and Y share a row, as do the horizontal and vertical guides; Bind to layer is a link button beside Rotation. The Text box starts one line tall and grows as you type.
- **Even inspector edges.** Reset badges now sit left of their control, so controls end the same distance from the panel's right edge as the labels start from its left.
- **Lighter typing and dragging.** A keystroke or a drag now redraws only the inspector rows it changes and leaves the Layers list alone. Zooming and panning no longer re-measure character height.

## [0.1.118] - 2026-11-04

### Changed
- **Liquid Glass on macOS.** The Layers sidebar, tab strip, header, status bar and inspector now show the desktop through macOS glass (Liquid Glass on macOS 26 and later, the frosted sidebar look before). The preview stays solid, so the glass never tints your artwork. A theme picked under View → Appearance now sets the glass too.
- **Rows and buttons no longer highlight as text.** Dragging across the Layers list, buttons or labels no longer selects their text. Text fields still select as before, and toast messages can still be copied.
- **No divider lines in the inspector.** Sections (Typography, Position, Color, Stroke, Template field settings) are now grouped by their headings and spacing alone.

## [0.1.117] - 2026-11-04

### Added
- **Turn the can's lighting.** A Lighting slider in the Can view's status bar turns the lights and reflections around the can, from -180° to 180°, so you can move the highlight to match a photo or proof. 0° is the old look, and the angle is remembered.
- **CMYK colours.** Type `cmyk(15,25,70,5)` into any colour field to print exactly those CMYK percentages in the PDF. The preview and PSD show an RGB approximation, and saved swatches keep CMYK colours as CMYK.

### Security
- **Safer update downloads.** Updated the built-in updater to a version whose zip library fixes a crash on a malformed update archive (RUSTSEC-2026-0429) and three older zip extraction flaws. Updates are still verified against Label Lab's signature before they are opened.

### Changed
- **Colour-profile embedding is deferred.** PDF exports keep CMYK fills and White Ink but do not embed an output ICC profile or claim PDF/X-4 compliance. In Acrobat, enable Overprint Preview manually before reviewing the White Ink separation.
- **Less explanatory text.** Removed helper lines that only repeated what the control next to them already shows: the notes under Language and Two-file export in Settings, under Margin inset, the template-field hints (Field label, Placeholder, Suffix), the link-slug note under a QR link (the preview line below it already shows the result), the "Page art always covers the full page" note, and the file-type hints in the drop zones. The Two-file export label now matches the other settings.
- **Simpler prompts and panels.** The save prompts when closing a tab or quitting now say one line: "Your changes will be lost if you don't save them." The Master menu shows a file name and last-used date only when two masters share a name. The Characters per inch info button and the Measurement caption above the units picker are gone. On raster image art the Metallic button now stays visible but greyed out, and its tooltip says why, instead of a note below it.
- **Masters from Label Lab 0.1.36 or earlier no longer open.** Opening one now says so and asks you to open it in Label Lab 0.1.116 and save it, which updates it to the current format. Labels from those versions still open.
- **Generic link placeholders.** The QR link and value boxes now show `https://example.com/beer/` as their example instead of a brewery's own address.
- **New tabs open on a neutral Starter master.** Label Lab no longer ships the Lolev design. A new tab or fresh install opens on **Starter**: name, style, ABV, volume, description and the government warning, with no logo or brand. Lolev is now an ordinary file, `masters/lolev.master`. Open it once (File → Open Master…) and the library remembers it; a Lolev label opened before that asks you to locate it.
- **`npm run generate`:** the old texture/mask/config form now needs `--master <file>`.
- **Faster start-up.** Label Lab now loads only the translations for the language you use, instead of all five, and opens straight in that language. A PDF or PSD export no longer loads every translation in the background either.
- **Label fonts load once.** Each label font file is now read once and shared by the preview, the export and the character-height checks, instead of being read separately for each.
- **Faster typing in the inspector.** Typing in a layer's Text field no longer redraws the Layers list, the rulers or the menu bar on every key, so about 30% fewer components redraw per key.
- **The 3D can looks like bare aluminium.** The can's top and bottom are now bright brushed silver, matching a printed can, instead of a dark mirror that turned the shoulder near-black.
- **New barcodes and QR codes start black with a white halo.** A newly added Barcode or QR layer is now black on white ink inside the white outline the Stroke switch already uses for codes, instead of metallic gold with a black outline. Scan a proof before printing.
- **Shorter export file names.** The suggested PDF, PSD and project file name is cut at a word boundary within 40 characters of the beer name, instead of the whole name.
- **Internal cleanup, no visible change.** The editor's view preferences, zoom and pan, and preview asset assembly moved out of the main editor file into three hooks; the app behaves exactly as before.

### Fixed
- **The 3D camera stays put after a gesture.** Changing artwork, lighting or the preview size no longer nudges the camera after you orbit or pan. Camera motion settles completely before the preview goes idle.
- **No white box around transparent images.** A PNG with transparency (a partner logo, say) now gets White Ink only under its visible pixels in the print PDF, the print PSD and the two-file mask files, instead of under its whole rectangle. Semi-transparent edges get partial ink. JPEGs and fully opaque PNGs still print on white ink edge to edge.
- **Translated labels for the new edge warning, colour hints and tab names.** Spanish, French, German and Portuguese showed some newly added messages in English, and an invalid colour in a `.master` showed an untranslated message.
- **Empty fields no longer print their placeholder.** An empty fillable field (such as ABV, Style or Description) still shows its placeholder on screen, but exported PDFs and PSDs, and `npm run generate`, now leave it blank instead of printing "#% alc by vol" or "Style". Everything else stays where the preview puts it.
- **Text that runs off the label is flagged.** A layer that runs past the label edge now gets a red dot in Layers and "Runs past the label edge" in its inspector. Export still works.
- **Values put back to the master's lose their override mark.** Dragging a layer back where it started, or setting a field back to the master's value, now clears the "This label sets" mark and its reset dot.
- **Tabs close from the keyboard with Delete.** With a tab focused in the tab strip, Delete or Backspace closes it (File → Close Tab and `⌘W` still work). The × is now a mouse target only, with a larger hit area, and a screen reader hears "(unsaved changes)" on the tab itself.
- **Save Master… sits beside the Master picker.** It appears at the end of the picker's row instead of on a new line, so the Layers list no longer jumps down on the first master edit. The picker's menu no longer shows a "Current master" heading over the master at its top.

- **Rulers no longer cover the label.** With the inspector open, the vertical ruler hid the label's left edge and the White Ink comparison handle. Fit now places the label inside the rulers, so the handle can be dragged.
- **The label's edge is visible in the light theme.** The white label now has a darker outline against the light workspace. The dark theme is unchanged.

- **Inspector fields stay in one column.** A field no longer jumps left when its reset dot appears, and every value, switch and button in the inspector now lines up on the same right edge, Minimum height and the Stroke switch included.
- **Tidier Typography and Stroke sections.** The Stroke heading has the same full-width divider as the other sections, with its switch level with the heading. Characters per inch now looks like Tallest character above it, and Line spacing, Heading scale and Letter spacing lose the icons no other row had.
- **Screen readers name the inspector and the text field.** The inspector is announced with the layer's name, and the rich text field is named by its visible caption.

## [0.1.116] - 2026-10-30

### Changed
- **The Mac title bar blends into the window.** On macOS the title bar is now transparent: the Layers sidebar runs up to the top edge of the window with the red, yellow and green buttons inside it, and the top strip drags the window (double-click it to zoom). The window title text is hidden, since the tab shows the file name. The Layers button now sits right beside the three buttons and stays put when you open or close the sidebar. Windows and Linux keep their normal title bar.

## [0.1.115] - 2026-10-30

### Changed
- **Translations tidied.** Removed an unused duplicate of the barcode module-width warning from the translation tables. The warning itself was already translated, so nothing you see changes.

### Fixed
- **Accessibility fixes for toasts and invalid layers.** A screen reader now reads each toast once; an error toast could be read twice. In the Layers list it now reads an invalid layer's reason, then how to drag it, along with the layer's name. The outline on a selected invalid layer is easier to see against its red tint, and pressing Option+T (Alt+T) while typing no longer pulls focus into the toasts, so it types the † character on a Mac. When more than four toasts are up, the one hidden behind them can no longer be reached with Tab or by a screen reader.
- **Toast fixes.** The **Switched to …** toast goes after about eight seconds, as soon as you change the label or master, or when you close its tab, so its **Undo** is never offered when it could do nothing. A failed Quit no longer replaces an earlier menu error. **Show layer** no longer moves the cursor in another tab if you switch tabs right after clicking it. A **Something went wrong** toast with no reason no longer starts with a blank line, and a failed **Show in Finder** on a folder path names that path instead of nothing.

## [0.1.114] - 2026-10-30

### Changed
- **Messages are toasts.** Export results, Save Master confirmations, warnings and errors now appear as toasts at the bottom of the preview, not in the header (a successful label Save stays silent). Up to four show at once, each in full. Successes fade after a few seconds; warnings and errors stay until you close them.
- **Export results and blocked exports.** After an export the toast names the files and offers **Show in Finder** (Show in File Explorer on Windows, Show in Folder on Linux); cancelling a save dialog shows nothing. Choosing Export while the label is invalid says **Can't export yet** with the reason and a **Show layer** button, which selects the layer and puts the cursor in its value field; that layer's row in the Layers list turns red with the reason.
- **Warnings name their file.** Opening a label or master that sets values aside shows a warning with the file's name, and it goes when you close that tab. Switching masters shows an **Undo** toast (about eight seconds) when it sets values aside. Messages about a tab's own problem (art that won't load, a preview that won't draw) come back when you return to that tab.

## [0.1.113] - 2026-10-29

### Fixed
- **Menu commands work again after you switch tabs.** Once a second tab was opened or another tab was chosen, every menu row and its shortcut (File → Open Label…, Open Recent, New Tab, Export, ⌘O, ⌘E, Check for Updates…) did nothing until the app was restarted. The menu now keeps working through tab switches.

## [0.1.112] - 2026-10-29

### Fixed
- **Window title in other languages.** A new document's window title now reads in the app language (for example "Sem título") instead of staying "Untitled".
- **Leftover mask PDF warning.** Exporting the combined print PDF into a folder that still holds an older `-mask.pdf` from a two-file export now warns you in the header, so only one file goes to the printer; `npm run generate` warns on stderr the same way. The old file is never deleted.
- **French and German Add layer button.** It now reads "Nouveau calque" / "Neue Ebene" and fits on one line in the Layers header.
- **Portuguese wording.** Benched values and variants now read "reservado(s)", and every save confirmation reads "Salvamos …".

## [0.1.111] - 2026-10-29

### Changed
- **One PSD with a White Ink spot channel.** Export PSD (`⇧⌘E`, was Export PSDs) now saves a single `{name}.psd`: the editable art layers plus a **White Ink** spot channel built from the mask, the same coverage as the print PDF's White Ink layer. The channel shows at 0% solidity, so Photoshop draws the art as-is. `npm run generate` keeps writing the PSD pair (it has no canvas to draw the mask).
- **Two-file export decides what ⌘E and ⇧⌘E save.** Settings → **Two-file export (art + mask)** (was Two-file PDF export) now covers PSDs too. Off, the default: one PDF and one PSD, each with White Ink inside. On: `⌘E` saves the art + mask PDF pair and `⇧⌘E` the art + mask PSD pair, and the one-file exports leave the menu. Export Artwork PDF and Export Mask PDF still show when it is on.

### Fixed
- **PSD previews show the label.** Exported PSDs used to save an all-black flattened image, so Finder, Quick Look and Preview showed nothing but black (Photoshop rebuilt the art from the layers). Each PSD now saves its plate drawn at full resolution, so every app shows the actual art. PSDs written by `npm run generate` keep the black preview.
- **Dots QR finders keep their ring in Photoshop.** The editable QR layer in exported PSDs drew each corner finder as a solid black disc, because Photoshop merges a shape's circles instead of cutting holes. The ring's hole is now cut out explicitly, so the finders match the preview and the PDF.

## [0.1.110] - 2026-10-28

### Added
- **One PDF with a White Ink spot layer.** Export PDF (`⌘E`) now saves the artwork and an outlined, overprinting **White Ink** separation in one file. Uploaded PNG masks preserve transparency, and outlined type uses the same ligatures as the artwork. Inspect it in Acrobat's Output Preview with Overprint Preview enabled; viewers without overprint preview can show magenta and white over the art. **Settings → Two-file PDF export (art + mask)** reveals the unchanged paired and individual PDF exports. Headless generation uses the same single PDF by default; `--two-file` keeps the old pair. PSDs are unchanged. Printer proof approval is still required.
- **Choose your app language.** Label Lab now supports English, Spanish, French, German, and Portuguese (Brazilian). Settings → Language follows your system by default or remembers your choice. Menus, controls, descriptions, and app messages switch without changing your label artwork. On macOS, Open/Save panels and system menu items now follow the macOS language too.

### Changed
- **Fixed layer controls.** The Layers list keeps Show, Lock and Remove in a compact, right-aligned group without crowded column headings. Eye and open/closed lock icons stay visible without hovering; hiding affects preview and exports, and the canvas lock can be switched both ways directly in the row. Each control has a 24px target, trash is spaced apart and available only on selected rows, and positions stay fixed. Background and mask keep an empty lock cell.
- **More relaxed UI copy.** Shorter descriptions and tooltips, with plain sentences instead of em-dash chains.
- **New Label Lab icon.** Updated the application icon across desktop platforms and the browser favicon. The macOS About window now receives the bundled high-resolution icon explicitly instead of relying on the system's fallback.
- **Interface library patch updates.** Tauri JS 2.12.4 and its dialog and file-system plugins, React 19.3.1, Lucide icons 1.61, react-dropzone 20.1.4 and zxing-wasm 3.1.6, plus newer build tooling; no change in behaviour.
- **Settings… is where Mac apps keep it.** On macOS it moved from Edit to the **Label Lab** menu, under Check for Updates…, and it has a shortcut everywhere: `⌘,` (`Ctrl+,` on Windows and Linux, where it stays under Edit).
- **The quit prompt says you're quitting.** With unsaved tabs, `⌘Q`, Dock → Quit or the window's close button now ask “Save changes to “…” before quitting?”, and say Cancel keeps Label Lab open, instead of offering to close the tab.
- **Power and lock sit in the inspector's header.** The inspector's Enabled and Locked switch rows are now two icon buttons beside ✕, so the layer's content comes first and both still work with the sidebar hidden.
- **Metallic is greyed out with no ink.** While a layer's Fill is "No ink" its Metallic toggle is disabled: there is nothing to plate.
- **Save Master… under the picker appears only when the master changed.** Moving, restyling or filling a layer for this beer is a label override that `⌘S` saves, so it no longer brings up the pink button (or pushes the Layers list down). File → Save Master… stays enabled while the label has overrides, so promoting them works as before.
- **Switching masters happens at once.** Picking another master, or File → Open Master…, no longer stops at a Continue card when the switch would hide filled fields; it switches straight away, and the header note names what was set aside with “⌘Z to restore”. Open Master no longer pops the sidebar open. One ⌘Z puts the label back on its old master; art the switch filled into an empty texture, mask or image slot stays.
- **Save Master skips the review when there is nothing to decide.** With no override or filled value to promote, Save Master writes straight away (Save Master As goes straight to the save dialog) and the header says “Saved lolev.master — 3 changes”. When the review does open, changes already in the master are a plain list; only the overrides and values you can promote have checkboxes.
- **Save in the close prompt keeps master edits too.** When a tab has unsaved master edits, the close or quit prompt's Save now saves the master first (straight to the file, or through the review when there are overrides to promote) and then the label. The extra **Review Master…** button and the warning that Save would discard the master edits are gone.
- **One question before quitting with several unsaved tabs.** With more than one unsaved tab, quitting or closing the window first asks once: **Review Changes…** (the prompt per tab, as before), **Discard All** or **Cancel**. A single unsaved tab still gets its own prompt straight away.
- **Restart Now works with unsaved tabs.** Restart Now (and Install and Restart on Windows) is no longer greyed out with a “save first” note: it walks the unsaved tabs the way quitting does, then restarts; Cancel keeps Label Lab running and the update waiting in the status bar.
- **Try again retries a failed update install.** After a failed install, Try again installs the same update again in one click instead of starting a fresh check.
- **Settings → Resolution is now PSD resolution.** It only sets the PSD raster resolution and the pixel ruler's scale; the PDFs are unaffected.
- **Esc keeps what you typed on the preview.** Pressing Esc while editing text in place on the preview now finishes the edit and keeps your typing, like Enter or a click away (and like Figma and Illustrator). Before, Esc threw the typing away. `⌘Z` still takes the whole edit back in one step, and a new Style typed this way joins the master's choices once.
- **One unit for every length, remembered.** Pick Inches, Millimetres, Points or Pixels once, in the ruler corner or the new View → Units menu, and the rulers, the inspector's X / Y / width / height / gap / wrap / module / QR size fields, the move and resize badge on the canvas and the margin inset all use it. It is remembered between sessions. Type size and letter spacing stay in points, and stroke width in pixels at 600 DPI.
- **Renaming in the inspector commits when you finish.** The layer name box now renames on Enter or when you click away, as one undo step, and Esc puts the old name back, the same as renaming a Layers row. It used to rename (and add an undo step) on every keystroke.
- **Re-exporting asks nothing.** The first PDF or PSD export in a tab opens the save dialog beside the `.label`, named after it; later exports of that kind rewrite the remembered destination without a dialog. **Export PDF As… / Export PSDs As…** choose a new place. Optional paired exports write the mask beside the art file without a second desktop dialog, replacing the pair together. Print PDF, legacy PDF pair and PSD destinations are remembered separately. Save Label As… makes the next export ask again.
- **PDF export no longer waits for the preview.** Export PDF is available as soon as a label opens; the "(rendering…)" note is gone.
- **`⌘E` on an invalid label shows what's wrong.** While export is blocked, `⌘E` and `⇧⌘E` select the first invalid layer, as clicking the header's reason does, instead of doing nothing.

### Fixed
- **Menu bar commands work after switching tabs.** In 0.1.109, File → Export, Settings… and the other menu bar commands could do nothing once more than one tab was open, while their keyboard shortcuts (`⌘E`, `⇧⌘E`) still worked: a background tab's menu could finish installing last and take the clicks. The menu now installs one tab at a time, so clicks always reach the tab you're looking at.

### Removed
- **The per-layer "Lengths in" mm / pt toggle and the status bar's "8 × 5 in" size readout.** The single unit above replaces both.
- **The image Scale field.** It multiplied the drawn size behind Width and Height's back, so a typed Width was not the drawn width. Width and Height are now the drawn size. Labels and masters saved with a Scale open with it folded into their width and height and print exactly as before; save them to keep it that way. One caveat: where a label changed an image's size or Scale and its master or variant also had a Scale other than 1, the label's own change no longer picks up that master Scale; check that image's Width and Height.
- **Controls that did nothing or repeated another.** Background and Metallic mask no longer offer Lock (in the inspector or the right-click menu); they can't be dragged, so it changed nothing. **Tint raster** shows only for PNG/JPEG art, since SVG art already takes the fill. The selected row's Rename (pencil) button is gone: use the inspector's name box, double-click the row, or right-click → Rename. The inspector's "Content" heading is gone; the field's own caption (Text, Code, Link, Texture…) names it.
- **The DPI readout in the status bar.** Change it in Settings → PSD resolution.
- **Settings → Appearance.** Choose System, Light or Dark from View → Appearance or the `⌘K` palette.
- **Single-plate PSD exports.** Export PSDs (`⇧⌘E`) writes both plates. The legacy paired and single-plate PDF commands are hidden by default behind the Two-file PDF export setting.
- **“Up to date” in the status bar.** The status bar shows the updater only while it is checking, has an update, is installing, needs a restart or failed; Check for Updates… still says when you're up to date.
- **The resting drop hint under the preview.** Dragging an image over the window still shows the background and metallic-mask drop zones.

### Fixed
- **Fill and Metallic recolour a text layer.** Changing a text layer's **Fill** or switching **Metallic** in the inspector now changes the drawn text straight away, on every line. Before, the text kept its old colour and plate until you typed into it. A line or run you gave the toolbar's **White ink underlay** stays on white ink. Labels and masters open unchanged, and the shipped Lolev master prints exactly as before.
- **Typing a new Style on the canvas adds one choice, not every prefix.** Double-clicking a choice field such as Style on the preview now opens the same plain box as the sidebar, and a new value joins the master's choices once, when you press Enter or Esc, or click away. Before, typing “Lager” added L, La, Lag, Lage and Lager to the list.
- **Cancelling a different-master open leaves no empty tab.** Cancel in the “This label was made with a different master” dialog, or in its Locate picker, now closes the Untitled tab that open made, so each cancelled attempt no longer leaves one behind.
- **Opening a file that isn't a `.label` says so.** Open With on another file, or a `.label` shortcut that points at a file of another type, now shows “isn't a .label file” in the tab strip instead of doing nothing. The file is not read.
- **Release builds are ready for code signing.** Once the Apple Developer ID and Azure Trusted Signing credentials are added to the release setup, published Mac builds are signed and notarized (no Gatekeeper warning) and the Windows installer is signed (no SmartScreen warning). Until then builds are signed exactly as before.
- **Readable update notes.** Bold text in the update dialog now renders as bold instead of showing literal `**` markers.
- **The shipped QR scans for ordinary beer names.** The Lolev master's dots QR now uses error correction Q instead of L. At L the black keyline made its gold dots hard to read, and most names failed to decode; at Q every name tested decodes. The code looks the same but is a little denser. A master you saved from the old Lolev master keeps L: set **Error correction** to Q on its QR layer and Save Master.

## [0.1.109] - 2026-10-27

### Changed
- **Image wells have a Browse button.** Texture, Metallic mask and custom image slots now open the file picker from a named **Browse** button; drop a file anywhere on the well as before. Clicking the well itself no longer opens the picker.

### Fixed
- **Blank and disabled barcodes no longer block export.** Clearing a label's barcode or switching its layer off now follows the same rule as a blank or disabled master barcode. Enabled, nonblank invalid codes still block export, including references and variant overrides.
- **Accessible inspector and layer controls.** Keyboard focus is visible on layer names without changing selection styling; fill and stroke color controls and image-selection actions have contextual accessible names.

## [0.1.108] - 2026-10-22

### Added
- **The Rendered view is back.** A new tile in the status bar, **Label | Mask | Rendered | Can** (key `3`, also View → Rendered and ⌘K), shows the label flat with the metallic foil and matte white ink lit the way they'll print, without wrapping it on a can. Orbit and pan it like the can; turned over, it shows blank stock. A **Curve** slider next to the tiles bends it the way it sits on a can, from flat (0%) to the can's own curve (100%), starting at a subtle 15%.

### Changed
- **Can moves to key `4`.** It now sits after Rendered in the status bar and the View menu.
- **A clearer Layers sidebar.** The selected layer is tinted blue (it used to be almost invisible), and selecting a layer on the preview scrolls its row into view. Rows show only the exception: a grey crossed-out power icon on a layer that's off (a layer that's on shows a darker one, so turning a layer off never makes its icon bolder) and a lock on a locked one (click it to unlock; lock from the inspector or a right-click). Pointing at a row shows just its power; the old power icon lit up when a layer was *off*. The row buttons are larger, Rename and Remove are buttons on the selected row (and a right-click menu on any row, with Lock) in place of the hover "…" menu, power sits at the right edge, the **Changed** filter sits on the Layers title line, and the multi-select hint moved into the row's tooltip. A variant's badge is no longer struck through while the variant is off.
- **Variant verbs live in the master picker.** Rename Variant… and Delete Variant are at the foot of the picker menu, under New Variant, instead of permanent buttons under it, and **Save Master… / Save Variant…** appears only when there is something to save.
- **Brighter, cooler colours.** Dark mode's olive-brown greys are now a cool grey with a hint of violet, and the accents are livelier in both themes: blue for the main actions (Save, the view tiles, switches), pink for edits that write the master (Save Master, + Add layer) in place of orange, plus clearer red, yellow, green and teal. Disabled Save Master no longer reads as a brown chip. Text contrast still meets the same minimums.

## [0.1.107] - 2026-10-21

### Added
- **A Layer menu.** Layer → Add Text, Image, Barcode and QR Layer, and Remove Layer (greyed out when nothing removable is selected; Delete / Backspace still does it), so the layer commands are in the menu bar and not only in ⌘K and the sidebar.
- **Appearance in the View menu and ⌘K.** View → Appearance (with a palette icon of its own) → System / Light / Dark, and the same three rows in the palette, switch the theme Settings → Appearance sets; the menu checks the current one, and System still follows the operating system.
- **View → Layers.** Shows or hides the Layers sidebar, checked while it is open, and the palette has it too. The sidebar button's tooltip now names its shortcut, `⌘B` (`Ctrl+B` on Windows and Linux), and screen readers call the button "Layers" too.

### Changed
- **Label commands say Label.** File → Open Label…, Save Label and Save Label As… (were Open Project…, Save Project and Save Project As…), the file dialogs call the file type "Label", Finder and Explorer list a `.label` file as a "Label Lab Label", and open and save errors read "Could not open label" / "Could not save label". Shortcuts are unchanged.
- **Save Master… has its ellipsis, and names the variant.** File → Save Master… opens a review, so it now ends in "…", and reads Save Variant… while a variant is the version you are editing, like the button under the master picker (which now uses the same words instead of "Save to Master…" / "Save to Variant…").
- **⌘K reads like the menus.** The palette groups its commands under File, Export, Edit, Layer, View and Appearance, names each one as its menu does ("Mask", not "Preview: Mask"; "Rulers", not "Hide rulers"), and marks a view or toggle that is on with a check, keeping that space on the other rows of the group so the names line up. The old wording still finds them, and New Variant, which is in no menu, is listed under Other.
- **A clearer master picker.** The menu now heads the master you're using **Current master** and the rest **Other masters**, and each master shows its file name and the day it was last used, so masters with the same name can be told apart. The ✕ that removes a master from the library sits at the right edge of its row.
- **Test tooling update.** happy-dom 21 for the DOM tests; the app itself is unchanged.
- **Interface library patch updates.** Tauri JS 2.12.3 and its dialog, file-system and updater plugins, Base UI 1.9, Lucide icons 1.56, ag-psd 31.0.3 and react-dropzone 20.1.3, plus newer build tooling; no change in behaviour.
- **Desktop runtime patch updates.** Tauri 2.12.2 and its dialog, file-system and updater plugins (Rust side); no change in behaviour.
- **Margin inset is locked as master geometry.** The ruler-corner settings now list Margin inset under a **Master** heading, locked until you unlock it, with a note that it changes the master. Rulers, guides and units stay session-only.
- **Pick units from the trim-size readout.** Clicking the status-bar size readout opens a **Units** popover with the same Inches / Points / Pixels choice as the ruler corner, with the current unit selected, instead of silently cycling to the next unit.
- **One Uppercase control in the inspector.** The text field's toolbar no longer repeats Uppercase; use the Typography **Uppercase** switch, which shows the override badge. The on-canvas toolbar keeps its Uppercase button.

### Fixed
- **Even icons in the in-window menu.** In the browser, the icons on check rows (View → Label, Rulers and the like) drew about twice the size of the other rows' icons; they now match.
- **The New tab button names the right shortcut.** Its tooltip read "⌘N" on Windows and Linux too; it now says Ctrl+N there.
- **Closing a tab offers to save the master.** When a tab has unsaved master edits, its close prompt now has a **Review Master…** button that opens the Save Master review in place of the prompt. Save the master and you return to the prompt to Save or Discard the `.label` (or the tab closes if the label was already saved); cancel the review and the tab stays open. You no longer have to Cancel and find File → Save Master yourself.
- **One view state for the status bar and View menu.** The status bar's "View Mode" button, which cycled views one click at a time, is now a Label | Mask | Can control you pick from directly. With the divider part-way (Compare), no view shows as current anywhere — before, the status bar said Compare while the View menu checked nothing and the status-bar cycle counted it as Label. View → **One Can** / **Four-Pack** (and the ⌘K palette) choose the can count, as the status bar's 1|4 does, in the Can view. The divider has a visible grip that stays on the sheet at both ends.
- **Status-bar controls look clickable, and Settings is grouped.** Zoom (its "%" inside the border), trim size and DPI carry a faint border so they read as controls; clicking the DPI readout opens Settings on Resolution. Settings now groups its fields under Output (Resolution, Bleed), Can preview (Corner radius, Edge softness) and Appearance.
- **Preview messages no longer overlap.** The image-drop hint shows over the 2D sheet only, not on the 3D can (a texture still drops in any view), and the can's "rendering…" spinner steps aside while an export's "Building …" note shows in the same corner.
- **The image-drop hint names both targets, and the drop overlay no longer dims the layer list and menu bar.** Before a texture is loaded, the hint under the preview says the left half of the window takes the background and the right half the metallic mask (PNG/WebP). While an image is dragged over the window, the background/mask chooser now covers the preview only, split where the window's middle falls, so the layer list, menu bar and tab strip stay visible. Drops still work anywhere in the window and still route by window half; dropping on an inspector field still loads that field.
- **A restored tab saves back to its file.** After crash recovery, a desktop tab that came from a `.label` saves to that file again when nothing has changed the file since that tab last opened or saved it and it is not open in another tab. Otherwise Save still asks where, and a note names the original file.
- **Open Master previews the switch, like the master picker.** File → Open Master… now adds the master to the library and, when switching would hide filled fields or variants, shows the picker's preview first (opening the sidebar if it was closed). Cancel leaves the label on its master; the opened master stays in the library. Before, the switch happened at once and the hidden values were only listed afterwards. The preview's counts (here and for a picker pick) now follow edits made while it is open, a second Open Master replaces or closes the first one's preview, and Cancel returns focus to the master picker.
- **The mm / pt toggle is labelled "Lengths in".** It applies to every layer and converts X, Y, binding gap, width, height, wrap width, barcode module width and QR size; its tooltip says so. Fields with a fixed unit (type size and letter spacing in points, stroke width in pixels, character height in millimetres) say why on hover.
- **The Lock tooltip says what the lock does.** "Locked on canvas: drag, resize and nudge are off. Typed values still apply." on the Layers row and the inspector switch. Lock behaviour is unchanged.
- **Character height explains itself behind an info button.** The two paragraphs under Characters per inch moved into the ⓘ beside it, read out by screen readers; the readouts and Minimum height field are unchanged.
- **The inspector says which layer it edits in a multi-selection.** With several layers selected it shows "Editing Brand only (3 selected)": the inspector changes the last-picked layer, while drag, reorder and Delete act on all of them.
- **A layer from a variant that is off reads Off in the inspector.** Its Enabled switch used to show on while the layer did not draw and edits to it were dropped. It now matches the Layers row, notes which variant adds it, and turning it on switches that variant on.
- **Page art no longer shows Position fields.** The Background and Metallic mask always cover the page, so their X and Y changed nothing but still marked the layer as changed. Nor do they show the mm / pt toggle. A position override already on one (X, Y, a guide or a binding) keeps a reset badge so it can still be cleared.
- **Stroke shows one reset badge, not two.** The heading badge shows while the stroke is off and the colour row's badge while it is on.
- **The inspector has a close button.** A ✕ beside the layer name closes the inspector and clears the selection, the same as Esc, so it can be dismissed with the mouse or keyboard. Clicking elsewhere still keeps a multi-layer selection.
- **The canvas checks numbers and codes like the sidebar.** Editing an ABV or a code on the preview no longer silently drops characters; what you type stays, and an out-of-range or malformed value shows its error right under the box (above it near the bottom of the sheet, so it isn't cut off), the same message the sidebar gives. The sidebar's number box also takes decimals such as 5.8 without the browser calling them invalid, and the arrow keys no longer round them to whole numbers.
- **Fill fields are captioned by what they take.** A number layer's field is captioned **Number** and a code layer's **Code**, instead of every field saying **Text**. A field label set in the master still wins.
- **Export and master errors stay up until they're dealt with.** Showing or hiding a plate, or picking a font, no longer clears an unrelated error in the header, such as a failed export or a refused master.

### Security
- **TLS library patches for the update check.** rustls 0.23.46, rustls-webpki 0.103.16 and webpki-root-certs 1.0.10 fix TLS downgrade, certificate-trust and secret-logging advisories (RUSTSEC-2026-0347/0348 and others). No change in behaviour.

## [0.1.106] - 2026-10-11

### Added
- **PDFs tell the printer where the die cut is.** Both the art and mask PDFs now declare a TrimBox (the 8 × 5in label, inside the bleed) and a BleedBox (the full page), so preflight and RIP software no longer assume the trim is the page edge. The PDF also names the Label Lab version that made it. What prints is unchanged.
- **A warning for characters the font cannot print.** The inspector's character-height section now names any character in a text layer that its font has no glyph for, as you type, instead of only at export.
- **`npm run generate -- --check`.** Validates every job in a batch and prints its errors and warnings without writing any files; it exits 0 only when every job passes.
- **File → Open Recent.** The desktop app remembers the last ten `.label` files you opened or saved to a new file (Save As, or the first Save). Pick one to reopen it, or choose Clear Menu to empty the list. A file that has moved or been deleted shows a readable error, announced to screen readers, and leaves the list.
- **Zoom from the keyboard and the View menu.** View → Zoom In (⌘= or ⌘+), Zoom Out (⌘-) and Zoom to Fit (⌘0) zoom the preview about its middle, in the 2D and 3D views.
- **Layer commands in the palette.** ⌘K now offers Add Text, Image, Barcode and QR Layer, and Remove Layer. Delete or Backspace removes the selected layers from the canvas too, not only from the Layers list; it still does nothing while you type in a field or while a button has focus.

### Changed
- **Exporting both PDFs or both PSDs asks where to save once.** In the desktop app the mask is saved beside the art file you choose, named after it with `-mask`. If a file with that name is already there, a save dialog opens on it so you can confirm replacing it or choose another name.
- **Internal cleanup, no visible change.** The desktop shell's Rust source is reformatted to the standard style and declares the minimum Rust version its dependencies need.
- **Dependency patch updates.** Tauri JS 2.12.1, Lucide icons 1.52 and barcode-reading updates, plus newer build tooling; no change in behaviour.
- **Tauri 2.12.1.** Patch updates to the app shell, file dialogs, updater and single-instance handling (Rust and JS sides together); no change in behaviour.
- **Internal cleanup, no visible change.** The dev-only stroke magnifier page moved from the repo root to `tools/strokecap.html`; `npm run strokecap` opens it there.
- **Internal cleanup, no visible change.** PSD barcode digits and the character-height check read font outlines through one typed font helper instead of a cast.
- **Unused exports removed, no visible change.** Types used only in the file that defines them are no longer exported.
- **Internal cleanup, no visible change.** The layer editing, inspector and preview code is reorganised into smaller files; the app behaves exactly as before.
- **Internal cleanup, no visible change.** The preview, PDF and PSD renderers share one rule for which plate the texture and mask print on, where barcode digits start, and how each plate picks its colours; printed output is unchanged.

### Fixed
- **Short hex colours print as they show, and unprintable colours are refused.** A `.label` or `.master` holding a 3-digit colour such as `#fff` used to look right on screen but print a different colour in the PDF; it now prints the colour you see. A file with a named colour (`gold`), a text line without a colour, or an ink plate other than white or metallic is refused on open with a message naming the layer, instead of printing black or failing at export. The document you had open stays open. The command line applies the same check to text it is given as styled lines and to a job's `overrides`.
- **One bad set-aside value no longer refuses a whole label.** A value benched by switching masters that is damaged is now dropped on open, and the rest of the label opens.
- **Number fields accept only plain numbers.** An ABV like `1e1`, `0x10` or `6.` is now flagged instead of printing as typed; a blank number field counts as not filled yet.
- **UPC entry is friendlier.** A UPC-A typed with the spaces or hyphens printed under the bars is accepted and stored as bare digits, and a wrong check digit now says what the digit should be.
- **A blocked export shows where the problem is.** Clicking the reason in the header selects the first invalid layer and opens it in the inspector, and the Layers list marks each invalid layer with a red dot. Screen readers hear the reason politely when export becomes blocked, instead of as an alert re-read on every keystroke.
- **PDF exports say when they are waiting for the preview.** Until the preview finishes rendering, the export entries in the menus and the palette read "(rendering…)" instead of just being greyed out.
- **Switching to a master that hides nothing skips the confirmation.** The master picker only asks to Continue when the switch would set filled fields or variants aside; otherwise it switches at once, and ⌘Z undoes it.
- **Panning and zooming stay smooth with a large master library.** The remembered-masters list is no longer re-read from storage on every pan or scroll step.
- **Raster images no longer offer a Metallic toggle that does nothing.** PNG and JPEG art always prints on white ink, so its inspector now says so instead; SVG art keeps the toggle.
- **Error messages read cleanly.** A failed 3D view load, font load or preview build no longer prefixes the reason with "Error:".
- **Quitting from the Dock a second time always quits.** On macOS, if the unsaved-tabs prompt never appears after Dock → Quit or logout (for example because the window has stopped responding), choosing Quit again within a few seconds now quits instead of being cancelled every time.
- **Opening the same label from the command line no longer opens it twice.** A `.label` passed as a relative path, or spelled with `./` or `..`, is now recognised as the file that is already open instead of getting a second tab.
- **A successful export no longer hides other errors.** Exporting a PDF or PSD used to clear the header's error message even when it was about something else, such as an image that failed to load, a refused master or a menu error. An export now only clears a message from an earlier export.
- **A click right after typing in a field is its own undo step.** An edit made within half a second of finishing a field no longer folds into that field's step, so one ⌘Z undoes only the click instead of both.
- **Error messages no longer start with a stray "Error:".** Update, restart, native-menu, 3D view, preview, character-height and dialog-load failures now show just the reason, matching the rest of the app.
- **Updates no longer fail on slow connections.** Downloading an update gave up after two minutes, so on a connection slower than about 1 Mbps every attempt failed. The download now has 15 minutes to finish.
- **The active tab's close button shows without hovering.** It rests dimmed on the selected tab so it can be found and tapped on touch; other tabs still show theirs on hover.
- **Deleting a variant or removing a well's file says how to undo it.** Delete under the master picker now leaves a note that ⌘Z brings the variant back. Removing a texture or mask with its × was not undoable at all; the well now offers Undo to put the file back. An image layer's well notes that ⌘Z restores its art.
- **A damaged remembered-masters entry no longer breaks opening labels.** A library entry missing its file path or name is now skipped instead of making a label open fail.
- **A label or master from a newer Label Lab is refused instead of downgraded.** Opening a file saved in a newer format now says it was made by a newer version and asks you to update, rather than reading it as an old-format file that saving would then overwrite with less.
- **A file with two images in one asset slot is refused.** A `.label` or `.master` whose texture, mask or custom image slot holds more than one file (for example after hand-editing the ZIP) is now refused instead of silently keeping one of the images. The open error names the slot and both files; Windows `Thumbs.db` and `desktop.ini` files left by a re-zip are ignored.
- **Turned-off layers stay readable in the layer list.** A layer that is off, or added by a variant that is off, now shows its name and variant badge in a muted grey that keeps enough contrast to read, instead of fading the whole row to half strength. The grey holds when the row is selected or hovered. A variant badge whose variant is off is struck through rather than fading further.
- **Screen readers name the View Mode button and saved color swatches.** The status bar's View Mode button now says which view a click switches to and announces keys 1–3; a saved swatch reads "Saved color #rrggbb" and announces Delete to remove it. Holding Delete removes one swatch instead of sweeping the whole saved list.
- **A failed or superseded image load no longer holds memory.** When opening a master whose images partly fail to load, when a master's template image arrives after that image is already loaded, or when a tab is closed while its master's images are still loading, the thumbnails for those images were kept in memory until the app closed. They are now only created for an image that actually lands in an open document.
- **A shared label no longer carries your folder names.** Saving a label now records its master's location relative to the label instead of the full path (which could include your user name); labels saved by older versions still find their master. Picking a remembered master whose file has been deleted, with no saved copy to fall back on, now drops it from the library instead of leaving it listed forever.

## [0.1.105] - 2026-10-09

### Fixed
- **The tab strip works with a keyboard and screen reader.** Document tabs show a focus ring when reached with Tab, Left/Right move between them, focus stays on the strip after you switch, add or close a tab with Enter or Space (closing focuses the next tab, and an unsaved close returns there once its dialog closes), and assistive tech announces them as tabs and says which one is active.
- **A label opens the master file it was saved with.** When two `.master` files share an id, a label now opens the one beside it (or in your library folder) instead of whichever the library remembered last, and saves back to that file. Opening such a label leaves your library's own copy in place, and **Use** in the missing-master dialog opens the tab's own master file. Save Master As now gives each new master a full-length id, so two forks can no longer end up with the same one.
- **The browser's saved-master store no longer grows without limit.** It keeps the 20 masters most recently opened, saved or used and drops older copies, so a full store can't stop new masters from being kept. A copy that can't be stored is now logged.
- **Removing a master from the library can be undone.** A note under the master picker says the `.master` file stays where it is, with Undo to put it back without browsing to the file.
- **Masters save and open when browser storage is full.** Save Master wrote the file but reported a failure and left the master marked unsaved; Open Master and a library pick failed too, and a label could miss its master file on disk. A full storage quota now only skips updating the remembered-masters list.
- **A label drops ids its master no longer has.** Opening a label on its own master, after that master lost a layer or a version, now sets those values and versions aside and says so, instead of carrying them in the file forever.
- **Screen readers hear when a tab has unsaved work.** A tab's close button now reads "Close <title> (unsaved changes)" instead of just "Close <title>".
- **Saving can no longer wipe out a label or master.** Desktop Save writes a temporary copy beside the file and swaps it in only once it is complete, so a crash or full disk mid-save leaves the previous file intact.
- **Faster typing in the preview.** The white-ink plate is no longer repainted on every edit while the comparison divider hides it; it paints when the divider reveals it.
- **A malformed .label is refused instead of breaking the canvas.** A shared label whose values or overrides have the wrong shape (non-text values, non-numeric positions, an incomplete added layer) now fails to open with a clear error instead of crashing the preview or saving bad geometry back.
- **Exports say what they're building.** While PDFs or PSDs export, the blurred preview reads "Building PDFs…" or "Building PSDs…" instead of "rendering preview…", so a long export no longer looks like a stalled preview. A PSD export shows the note even while the preview is still loading, and screen readers announce it.
- **Background failures show up instead of vanishing.** A save, export or open that fails outside its own error handling now shows a dismissible alert with the reason, rather than failing silently.
- **Two windows saving masters at once no longer drop one from the library.** Each remembered master now has its own storage entry, so a save in one window can't overwrite a master another window just added. An existing library carries over on the next save. The Master menu now lists remembered masters by name.
- **Saving an oversized label says why.** A label whose art exceeds the file size limit now shows "Could not save project" instead of failing silently, and Save in the close-tab prompt keeps the tab open. An image too large to encode reports its size instead of a cryptic error.

### Changed
- **PSD export no longer freezes the window.** The layered PSD is built in a background worker, so the editor stays responsive while a full-resolution file is written. Image decoding and PDF export still run on the main thread.
- **Faster preview after art changes.** Swapping one image or page-art switch re-decodes only that asset; the others keep their decoded copies.
- **Smoother fill changes on tinted raster art.** Changing the fill of an image layer with Tint raster on no longer stalls the preview on every color step; exports are unchanged.
- **Typing on a label with a texture or mask is lighter.** The preview paints the page art once per zoom level and reuses it, instead of rescaling the full-size image on every keystroke.
- **The first preview loads only the fonts the label uses.** Opening a label fetches its master font and any layer font overrides instead of every bundled family; another font loads when a layer first picks it.
- **Export confirms what it saved.** When an export finishes, the header names the files it wrote, such as both the art and mask PDFs, and screen readers announce it. The note clears on your next edit.
- **Smoother typing in the 3D view.** The foil-mask pass over the label texture now runs in a background worker instead of stalling the editor on every rebuild.
- **A little less code to load at startup.** Settings, the Save Master review and the ⌘K command palette now load the first time you open them instead of with the editor, trimming the startup code by about 60 kB.

### Added
- **Unsaved tabs survive a crash.** Label Lab keeps a recovery copy of every tab with unsaved changes. After a crash or forced quit, the next launch offers to restore them. A restored tab still counts as unsaved until you save it, and Save asks where to write. Dismissing the offer without choosing keeps the copies for the next launch.

### Security
- **Updater TLS fix.** rustls 0.23.45 closes RUSTSEC-2026-0285 in the update check's HTTPS connection.

## [0.1.104] - 2026-10-08

### Fixed
- **A label whose master can't be found asks instead of failing.** Open it on the current master or locate its `.master` file; values the master lacks are set aside, not lost.
- **Locate .master… says why it failed.** If the picked master can't be read, the error shows instead of the dialog silently asking again. A browser with no file picker says so.
- **A label keeps opening after its master file changed.** When the file a
  master was remembered at now holds a different master, a label still opens
  with its remembered copy every time, not just the first.
- **A restart reopens the master file that is on disk.** If the last master's
  file had been saved again as a new master over the same path, a new tab
  fell back to shipped Lolev on the first launch and only found the file on
  the next one. It now opens the file straight away.
- **A new tab keeps the master's own images.** Art placed in the master,
  such as a script logo, now shows when the app opens or a tab is added. Only
  the last beer's background, mask and Collab logos are left off.
- **The metallic mask accepts WebP.** Drop a .webp on the mask field or the mask half of the window chooser. The PDF gets a lossless PNG copy.
- **A WebP background stays WebP when you save.** The label and master files keep the image you dropped. Only the PDFs carry a PNG copy, because the PDF embed takes PNG and JPEG only.
- **A barcode's Solid background setting must be on or off.** A hand-edited
  file with any other value is reported instead of printing differently from
  what the inspector shows.

### Changed
- **Remove a master from the Master menu with the × on its row.** It sits at
  the right of each remembered master, so it no longer takes picking the
  master and waiting for its preview first. The master file stays where it is.
  From the keyboard, highlight the row and press Delete.
- **Every menu row has an icon, the ones macOS itself uses.** The Mac menu
  bar now shows the system's standard symbols on File, Edit and View rows,
  including the View checkmarks, and they follow light and dark mode. The
  browser menu draws the closest match for each.
- **Tauri 2.12.** The app shell, dialogs, file access and updater move to Tauri 2.12 (Rust and JS sides together), with three.js 0.186.1.
- **Node type definitions 26.** Build-time only; the app itself is unchanged.

## [0.1.103] - 2026-09-29

### Added

- **Remembered masters can be removed from the library.** Pick one in the
  Master menu, then Remove. That drops it from the list on this computer,
  including an older copy the app had remembered. The master file stays
  where it is.

### Fixed

- **A label keeps the master file's latest save.** Opening a label whose
  master was saved again over the same file uses that file. It no longer
  reopens an older copy remembered from the previous save, and reopening
  the label keeps the file's current template.

- **The browser matches the desktop icon and menu symbols.** The tab shows
  the Label Lab mark. A menu row shows a symbol in the browser only when the
  Mac menu shows one, and it is the same symbol.

## [0.1.102] - 2026-09-28

### Fixed

- **Barcode white ink follows the stroke.** The mask outlines each bar and each digit the way the artwork does. A box around the digits no longer prints white ink past the halo.

## [0.1.101] - 2026-09-28

### Changed

- **A barcode stroke can be a halo or a solid background.** The stroke
  still outlines the bars and the digits. Solid background, off unless you
  turn it on, fills the barcode box with the stroke colour so a textured
  label stays clear around the code. Preview, PDF and PSD all follow it.

## [0.1.100] - 2026-09-27

### Changed

- **Stroked QR codes no longer sit on a solid square.** The quiet-zone
  backing added in 0.1.99 is gone; a QR stroke outlines its modules again,
  in the preview, PDF and PSD.

### Fixed

- **Images promoted into a master stay with it.** Ticking a label's image
  in the Save Master review now writes the image itself into the .master,
  including when a variant such as Collab is on, so reopening the master no
  longer drops it. If the label never had the image file, Save Master now
  says so instead of saving quietly without it.

## [0.1.99] - 2026-09-27

### Changed

- **Desktop runtime updates.** Tauri 2.11.6 and the dialog, file, updater and
  single-instance plugins move to their latest patch and minor releases.
- **Library updates.** React 19.3, Base UI 1.8, Three.js 0.186 and the Tauri
  dialog, file and updater plugins move to their latest minor releases.
- **Build toolchain updates.** The app is now bundled with Vite 8 (Rolldown)
  and tested with Vitest 5; no change to how it looks or behaves.
- **Number fields in the inspector now accept only numbers.** Letters (like
  the "e" in "1e2") can no longer be typed into a size, spacing, position,
  or render setting. When you leave a field it always shows the value that was
  applied, and text that isn't a number (a lone "-") goes back to it. Arrow
  keys now step by the same amount as dragging the label (for example, letter
  spacing moves 0.1 pt per press instead of 0.01 pt), in millimetres as well
  as points; Alt+arrow steps finer. Dragging a label moves one step per pixel
  at any pointer speed, so dragging back to the start restores the value.
- Internal cleanup with no operator-visible change: a retired developer
  comparison page, the unused PDF-rendering dependency it pulled in, and the
  superseded first-generation master model are gone. Old `.master` and
  `.label` files still open exactly as before.
- Internal: the code is now linted (React hook rules and unused code) on
  every change; a few unused imports and an unused font-measure state were
  removed. No change in behavior.
- **Faster startup and smoother typing.** The 3D can view now loads the
  first time you open it instead of with the editor, cutting the startup
  code by about 40%. The label preview also stops re-reading the logo and
  QR shapes on every keystroke.
- **A crash no longer blanks the window.** If the editor hits an error it
  cannot recover from, it now shows the message and a Reload button instead
  of an empty page.
- **Opening files keeps working after an internal error.** If an internal
  error interrupted queuing a double-clicked `.label`, every later file open
  could crash the desktop app; it now carries on.
- **Shared labels cannot point the app at arbitrary files.** A `.label`'s
  remembered master path is only read when it sits beside the label or
  beside a master you already registered; otherwise the error asks you to
  open that `.master` once.
- **The desktop window enforces a content security policy.** Only the app's
  own bundled code and assets may load; nothing from the network.
- **Internal cleanup, no visible change.** Unused code and an unused
  interface component were removed from the app. Labels, exports, and the
  editor behave exactly as before.

### Fixed

- **QR codes scan on any texture.** A stroked QR now sits on a solid square
  of its stroke colour that covers the code and its four-module quiet zone,
  in the preview, PDF and PSD, so light art no longer shows through it.
- **Exported PSDs open at print size.** A PSD now records its export
  resolution (600 ppi by default), so Photoshop, Preview and Finder show it
  at the label's physical size instead of as a 72 ppi image roughly eight
  times too large.
- **Barcode backgrounds stay clear on textured labels.** A continuous backing
  covers the bars, digits and quiet zones across preview, PDF and PSD.
- **Exports report cancellation and partial saves.** Cancelling artwork stops
  the paired export, and a failed mask save names the artwork already saved.
  Unsupported font characters report their names before print files are written.
- **File dialogs follow one save policy.** Native Master Save As writes the chosen
  name once; cancelled and refused writes retain their existing save identity.
- **Colours identify master-writing actions.** Save Master, promotions and layer
  additions use the attention accent; destructive controls use readable text colours.
- **Windows and Linux offer Help → Check for Updates.** The comparison divider
  works by keyboard, and the sidebar uses the same collapsible layout at every width.
- **Keyboard editing keeps its place.** Cancelling text restores the prior saved
  state; formatting preserves authored case; layer deletion and reordering keep
  focus and announce changes. Guides, swatches and the can preview work by keyboard.
- **Updates protect unsaved tabs.** Restart waits for saving, Windows checks again
  before installing, and failed updates remain visible with a retry action.
- **Inspector controls match their behavior.** Hex colors accept shorthand,
  scrubbing stays steady when modifiers change, and page art explains its fixed fit.
  Rejected file drops and master switching now explain what happened.
- **Paragraph endings keep natural spacing.** Justification expands only wrapped
  continuation lines, including rotated text, across preview and exports.
- **Shortcut hints match the platform.** Windows and Linux show Ctrl and Shift,
  and Save Master As identifies the new file it creates.
- **Saving protects edits made while a file is writing.** Newer edits remain
  unsaved, and Save Master preserves them. A failed browser write reports an
  error; cancelling Save As keeps the original save target.
- **Bad labels and image loads report errors without replacing the open work.**
  Archives skip unrelated files and Finder metadata, and reject assets above
  128 MiB or a combined unpacked size above 256 MiB.
- **Legacy label-only layers can be inspected, moved, edited and removed.**
  Save Master also lists changed margins and document settings accurately,
  and distinguishes resetting a variant override from deleting a layer.
- **Switching masters preserves variant precedence on return.** New variants
  receive unused names. Each arrow-key press is its own undo step (a held key is
  one), and barcode resizing keeps module widths free of floating-point noise.
- **Edits during a save and in-place cancels keep their state.** A promotion
  survives edits made while Save Master writes, and cancelling in-place text after
  a save marks the tab unsaved. A loaded image no longer hides other messages.
- **Label-only layers keep their contents.** Their values survive a master
  switch, the inspector no longer offers to reset their fields, and a label whose
  layers can't be drawn fails to open instead of closing every tab.
- **Editor input no longer changes the wrong thing.** Bold across a line break
  keeps the text, typing a hex colour applies only complete colours, Add layer
  keeps the new layer selected, and 3D can arrow keys no longer move the layer.
- **Exports finish in more cases.** A slow browser export downloads when the
  save picker is refused, and ™️ ©️ ®️ from the emoji picker print.
- **The command line prints what the app prints.** It includes a label's own
  legacy layers and accepts overrides valid under the label's enabled variants.
- **Saving a master while switching masters keeps each in its place.** Opening
  another master during a Save Master write keeps its save target, and a promoted
  layer deleted during the write no longer drops the other promotions.
- **Layer and variant edits no longer fail on stale state.** Deleting with a
  stale selection removes the rows that exist, reordering a label-only layer no
  longer errors, restored variants keep their precedence, and a recreated variant
  never inherits a deleted one's id.
- **Label files stay openable.** Saving refuses an image over the size limits
  that opening enforces, and opening checks each image's real unpacked size.
- **Barcode backgrounds match the barcode box.** The backing fills exactly the
  box used for selecting and snapping; Code 128 gains a 10-module quiet zone so
  it never prints past the trim.
- **Controls behave consistently.** ⌘B works from the inspector, a cancelled
  touch no longer swallows the next tap, guides can't be added while hidden,
  Continue runs once, render errors show after a cancelled export, focus stays
  in place after deleting swatches and layers, and repeated reorders are announced.
- **Updates retry without downloading twice**, and a failed update check clears
  when closed.
- **The command line names unsupported image types** instead of only WebP.
- **QR error correction shows the actual default, L.**
- **Black text and vector artwork stay on the black plate.** PDF exports
  preserve neutral vector inks through CMYK conversion without turning
  colored artwork black. Raster images still use the printer’s color profile.
- **A pasted tab prints the way the preview shows it.** Text pasted from a
  spreadsheet (or any tab or other invisible control character, whether
  pasted, in a saved label or set from the command line) used to print as
  several spaces, shifting a centred line and overlapping the next run. It
  now prints as the single space the preview shows.
- **Closing a tab frees its images.** A closed tab used to keep its
  texture, mask, and image-layer art in memory for as long as the app stayed
  open. Closing it now releases them, and an image that fails to load no
  longer leaves a copy behind.
- **Dragging a layer back to where it started puts it back exactly.** Moving
  a layer away and then returning the pointer to its starting point (on one
  axis or both) used to leave the layer at its last offset on that axis. It
  now lands back where the drag began, and the drag is still one undo step.
- **The QR "followed by" picker shows what you picked.** It reads "nothing"
  or the text layer's name, matching its menu, instead of `none` or the
  layer's internal id.
- **The inspector's other dropdowns show their labels too.** Input, Symbology,
  Fit, QR style and Error correction read "Rich text", "UPC-A", "Cover",
  "Rounded" or "M (default)" instead of the raw `text`, `upc-a`, `cover`,
  `rounded` or `M`.
- **An image dropped on a switched-off variant's layer shows right away.** The
  layer's drop area names the loaded file instead of still saying "drop or
  click" until the variant is switched on.
- **Reordering a version's own layers now counts as a master change.**
  Moving a layer that only a version adds (such as Collab's Lead-in) up or
  down the layer list now enables Save Master and shows as "Reordered" in
  the Save Master review, instead of being silently dropped unless something
  else changed.
- **Deleting a version no longer hides the one you're working in.**
  Deleting any version other than the current one also switched off the
  current one; now only the deleted version goes away.
- **Deleting a version whose layer another layer is bound to now goes
  through.** Binding a layer below one a version adds (Volume below the
  Collab lead-in), then deleting that version, was refused with "bound to
  missing layer"; the bound layer now lets go and stays where it was.
- **Deleting a layer another layer is bound to on this label no longer
  freezes the preview.** A binding made in the inspector but not yet saved
  to the master (Volume bound below Logo, then Logo deleted) now lets go
  and keeps the bound layer where it was, instead of showing "bound to
  missing layer" with a stale preview. A binding saved to the master whose
  position was not also saved no longer jumps back to where it sat before
  it was bound.
- **`⌘K` no longer opens the command palette on top of an open dialog.** With
  the Save Master review or Settings open, `⌘K` does nothing; from the label
  it still opens the palette, and inside the palette it still closes it.
- **`⌘Z` inside an open dialog no longer undoes the label behind it.** With
  the Save Master review or Settings open, `⌘Z` / `⇧⌘Z` (and Edit → Undo /
  Redo) leave the canvas alone; in the inspector and its color picker they
  still undo your last edit.
- **Shortcuts no longer act on the tab behind an open dialog.** With the Save
  Master review, Settings or the command palette open, `⌘W` no longer closes
  the tab underneath, and `⌘N`, `⌘O`, `⌘S`, `⇧⌘S`, `⌘E`, `⇧⌘E` (and their
  menu items), `⌘B` (sidebar), the arrow-key nudge and the view keys
  `1`/`2`/`3`/`R`/`G` do nothing until the dialog is closed. With no dialog
  open, `⌘S` still saves from inside a text field.

## [0.1.98] - 2026-09-25

### Fixed

- **Undo brings back replaced or cleared layer images.** Dropping a new image
  on an image layer (or clearing it) and then pressing `⌘Z` restores the
  original art, instead of leaving the layer blank and saving a project with
  its image missing. Saved `.label` files also no longer carry images the
  label has stopped using.

- **Switching off a layer another layer is bound to no longer breaks the
  preview and export.** Turning off Description with Collab on (the collab
  lead-in hangs below it), switching to a version whose layers hang off a
  layer you turned off, or resetting a bound layer back on is now refused
  with a message naming the binding, instead of leaving the preview in an
  error state. Switch off or unbind the layers bound to it first.

- **Dropping a file on the window no longer replaces it.** A dropped
  `.label` now opens as a project, the same as File → Open Project… (in the
  current tab if untouched, otherwise a new one). A PDF, SVG, or other file
  the app doesn't take, dropped outside a file well, is ignored. Before,
  either one navigated the window to the file and lost every open tab.
  Textures and masks still drop as before.

- **Invalid entries stay in the field.** Typing an invalid barcode code (such
  as `ABC123`) or an out-of-range number (such as an ABV of `-3`) now leaves
  what you typed in the inspector field, marked invalid with the error
  beneath it, instead of snapping back to the master's code or going blank.
  The preview and exports still skip the invalid value.

- **The close-tab prompt now warns about unsaved master changes.** When the
  tab's master has changed (a layer added, removed, or reordered), the Save /
  Discard / Cancel prompt adds a line saying those changes will be discarded
  unless you Cancel and use File → Save Master. Save still saves the label
  and closes the tab.

- **Old labels with an ABV like "6.5%" open cleanly.** Labels saved when the
  ABV field carried its own percent sign no longer open with "Expected a
  number." and a blank ABV that blocked export; the sign is dropped on open,
  since the label already prints "% alc by vol".

- **Re-zipped label and master files keep their art.** A `.label` or
  `.master` that was unzipped and re-compressed with Finder or `zip -r` now
  opens with its texture and mask instead of an empty, nameless image.

- **Older JSON-only masters open even when an editor touched them.** A
  legacy `.master` saved as plain JSON now opens when it starts with a
  byte-order mark or a blank line, instead of failing with "invalid zip
  data".

- **Moving a label to another master and back restores all its text.** Text
  set aside while a label sat on a master without that field (including text
  carried over from older label files) now comes back when the label returns
  to a master that has it, instead of staying set aside for good.

- **PSD text sets with the same letter spacing as the PDF.** Editable type
  layers in exported PSDs now turn Photoshop's auto-kerning off, so Barlow
  Condensed text no longer sets tighter in Photoshop than in the PDF and the
  preview. Poppins labels are unchanged.

- **Collab SVG logos keep their rectangles, circles, and other basic shapes.**
  Shapes drawn as rectangles, circles, ellipses, polygons, polylines, or lines
  were dropped, so the rest of the logo was blown up to fill the slot (and a
  logo made only of shapes wouldn't load at all). They're placed now. An SVG
  that relies on clones, live text, or embedded images is refused with a
  message naming the element, instead of silently losing that part.

- **⌘S on a saved document no longer opens the browser's Save Page dialog.**
  In the browser, a shortcut whose command is unavailable right now (Save
  with no unsaved changes, Export while exports are blocked) now does
  nothing instead of falling through to the browser's own action for that key.

- **Editing text on the canvas no longer tightens the letters.** The on-canvas
  text editor now sets Barlow Condensed with the same letter spacing as the
  preview under it, so text stays put when you start typing. Poppins labels
  are unchanged.

- **An over-long QR value now shows a clear message.** A QR payload too long
  to fit in any QR code used to report a cryptic "code length overflow" (or
  an "undefined" error on export). It now says the value is too long, how
  many bytes it is, and to shorten it or lower the error correction level.

- **Set-aside style lines and barcodes in older labels come back.** When an
  older label's style line or UPC was set aside because its master had no
  place for it, moving the label onto a master that has one now restores the
  value instead of losing it.

- **Collab SVG logos load whatever quote style or line breaks they use.** SVGs
  written with single-quoted attributes, or with attributes on their own lines,
  were refused ("Logo path is missing d attribute"), and a single-quoted group
  transform was ignored, which put the art in the wrong place. Both now load
  and place correctly.

- **⌘S, ⌘O and ⌘E work while you are typing in a field.** In the browser,
  the ⌘ shortcuts (save, open, new and close tab, export) used to do nothing
  while a text field had focus, and ⌘S opened the browser's Save Page dialog
  instead. They now run from anywhere. Single-key shortcuts (1, 2, 3, R, G)
  still type into the field, and ⌘Z still undoes the field's own typing.

- **Opening a file brings Label Lab to the front on Windows and Linux.**
  Double-clicking a `.label` while the app is already running (even
  minimized) now restores and focuses the window, so the file's tab is in
  view instead of opening out of sight. Launching the app again from its
  icon also surfaces the running window.

- **Save Master lists only the layers you actually moved.** Moving one layer
  to a new place in the stack now shows a single "moved" row in the Save
  Master review, instead of flagging nearly every layer it passed.

- **Save Master review stays with its tab.** Opening or switching to another
  tab while the Save Master review is up now hides it until you return, so
  confirming can only write the master of the tab you are looking at.

- **View menu checkmarks stay put.** In the desktop app, choosing the view you
  are already in (View → Label while showing the label, or View → Can in the
  can view) no longer clears its checkmark.

- **Files opened while Label Lab is starting up open right away.** A `.label`
  double-clicked in the moment the app was still loading could sit unopened
  until the next file was opened; it now opens as soon as the app is ready.

- **Opening a file no longer replaces one you just opened.** A label opened
  through the Open dialog stayed "untouched" in the browser build, so the next
  Open silently swapped it out of its tab. Any opened label now keeps its tab,
  and the next Open goes to a new tab. Only an untouched Untitled tab is reused.

- **The on-canvas editor keeps an invalid entry, too.** After an invalid
  entry was rejected (such as an ABV of `25`), double-clicking the layer on
  the preview opened its editor on the master's value, or blank. It now
  shows the value you entered, the same one the error names and the
  inspector field shows.

- **Text formatting buttons work from the keyboard.** In a sidebar text field,
  Shift+Tab now reaches the Header, Bold, and White ink buttons instead of
  hiding them, and they apply to the text you had selected.

- **Dragged positions save as clean numbers.** Moving or resizing a layer on
  the canvas, and binding or unbinding one, now lands its position (and a
  resize its size) on the same 0.01pt grid the inspector types and the arrow
  keys nudge on, so Save Master
  shows `x: 292.56 → 193.09` instead of `193.08552000000003`.
- **Save Master names an edited text line.** A changed line reads
  `lines: 1 → 1 ("Old" → "New")` instead of the uninformative `1 → 1`.

- **A failed restart keeps the installed update.** If Restart Now fails,
  closing the error puts you back where you were: the status bar still offers
  Restart to finish, and Label Lab → Restart to Update opens the restart
  dialog instead of an empty one.

- **Switching to the 3D can view repeatedly stays smooth.** Leaving the can
  view now releases its graphics context right away, so toggling 2D and 3D or
  switching tabs quickly no longer piles up contexts until the browser starts
  dropping them.

- **Millimetre fields keep the number you typed.** Typing 50 in a millimetre
  position or size field no longer comes back as 49.999 on blur (or 10 as
  10.001). Fields show the shortest millimetre reading that stores the same
  value, and keep a third decimal only where it matters.

- **Every way of quitting on macOS asks about unsaved tabs.** Dock → Quit,
  logging out or shutting down, and AppleScript `quit` now run the same
  Save / Discard / Cancel prompt as `⌘Q` instead of quitting and losing the
  edits. With unsaved work open, Label Lab stops a logout or shutdown until
  you've decided; with nothing unsaved it quits right away as before.

- **The inspector stays 300px wide in a narrow window.** Below 640px it took
  three quarters of the window and covered the label. Above that it was 312px
  and overlapped the canvas by 12px. It is now 300px at every width, and the
  label recentres in the space beside it.

- **An empty QR layer draws nothing.** Clearing a QR layer's value used to
  print a real, scannable QR code for a single space. An empty QR layer now
  draws nothing on the canvas, in the PDFs, or in the PSD, the same as a
  barcode with an invalid number.

- **The development window always loads its own editor.** `npm run dev` now
  serves only on port 5173 and stops with an error if another app already
  holds it, instead of quietly moving to 5174 while the Label Lab dev window
  kept loading whatever was on 5173.

- **Command palette shortcuts line up on the right.** The key hints in the ⌘K
  palette now sit flush against the right edge of every row, instead of
  floating mid-row at a position that changed with each command's name.

- **Ruler numbers stay clear of the unit corner.** When a vertical-ruler
  number would run up into the corner box (e.g. "-0.5" over "in"), its label
  is left out; the tick mark still shows.

- **The drop overlay no longer flickers on macOS.** When you drag a texture
  or mask image across the window, the "Background texture / Metallic mask"
  overlay now stays up as the pointer moves over the canvas and panels. It
  used to blink off at every element edge in the desktop app. It still
  closes when you drag out of the window or drop.

- **Variant badges say what the variant did.** Hovering a layer's variant
  badge now reads "Changed by the Collab variant" on a master layer the
  variant only overrides, and keeps "Added by the Collab variant" for a
  layer the variant adds.

- **Number fields show the value they applied.** Typing a number in
  exponent form, such as `1e2` in Size, applied 100 but left `1e2` in the
  field after you clicked away. The field now shows `100`. This covers
  every inspector number field, including optional ones like wrap width.

## [0.1.97] - 2026-09-24

### Fixed

- **No more endless "rendering label…" spinner on a label with an error.**
  A value the label can't print (such as an invalid barcode) no longer stops
  the preview: it keeps drawing with the master's value in that spot, and the
  header's error message still blocks export until you fix it.
- **Escape inside the inspector no longer closes it.** Pressing Escape in an
  inspector field (to cancel a typed value or dismiss its suggestions), while
  editing text on the preview, or mid-drag now only cancels that action; the
  layer stays selected and the inspector stays open. Escape with no field
  being edited still closes the inspector.
- **Empty text layers stay clickable and editable.** A new Text layer, or one
  whose text you have deleted, keeps a small box on the canvas: you can click
  to select it, see its outline, and double-click to type into it. Deleting
  every character while editing on the canvas no longer closes the editor
  and sends your next keystrokes to menu shortcuts.
- **Removing a layer no longer moves the layers bound below it.** A layer
  bound below the removed one now takes its place exactly where the removed
  layer sat, even when that layer was positioned from a guide, anchored at
  its bottom, or bound to another layer. Previously it could jump to the top
  of the label or land below the vacated spot.
- **Save Master no longer fails when promoting a layer binding.** Binding a
  layer to another in the inspector and then promoting it in the Save Master
  review now writes the whole binding (target, side, and gap) to the master
  as one row, instead of throwing "invalid binding". If a promotion is ever
  rejected, the error now shows in the header instead of the save silently
  doing nothing.
- **A file that fails to open no longer takes over the tab.** If a `.label`
  can't be opened (for example its artwork won't decode), the tab now stays
  exactly as it was — still showing the previous file and still saving to it.
  Before, the tab showed the failed file's content while Save (`⌘S`) still
  pointed at the previous file, so saving overwrote it. A master that fails
  to open likewise no longer becomes the Save Master target.
- **Escape during a drag no longer undoes your previous edit.** A move or
  resize on the canvas is always its own undo step. Before, a drag whose first
  movement snapped back to where it started could merge into the edit you made
  just before it, so pressing Escape to cancel the drag (or `⌘Z` afterwards)
  took back that edit too.
- **Collab SVG logos with clipping paths now fill their slot.** SVGs exported
  with a clip path, mask, or other hidden definitions (Illustrator adds these
  routinely) were drawing that hidden shape as ink, which shrank the real logo
  to a speck. Commented-out shapes were drawn too. Only the visible artwork is
  placed now.
- **Desktop File → Open Project remembers where the file lives.** Opening a
  `.label` from the menu now uses the macOS open dialog, so `⌘S` saves back
  to that file instead of asking where to save, and opening the same file
  again (from the menu or Finder) switches to its tab instead of opening a
  duplicate.
- **Unsaved master edits now keep the close prompt armed.** Adding a layer
  (or any other master edit) and then saving the label with `⌘S` no longer
  lets the tab or window close silently: the tab keeps its unsaved dot, closing
  asks first, and the updater warns before restarting, until you save the
  master with Save Master.
- **Double-clicking a layer's name renames it again.** In the Layers list, a
  double-click on a row now opens the inline rename box, as it always should
  have; the row menu's Rename still works too, and dragging a row to reorder
  is unchanged.
- **Undo and redo from the keyboard mark the label unsaved again.** In the
  browser, pressing ⌘Z or ⇧⌘Z after saving now enables Save and makes closing
  the tab ask first, just like Edit → Undo/Redo, so an undone change is no
  longer silently lost.
- **Undo after inspector typing only undoes the typing.** Typing in an
  inspector field (Text, Link, Code, Value) is now its own undo step. Before,
  it merged into whatever you did just before it (a move, a toggle), so `⌘Z`
  took back both at once.
- **Collab SVG logos with quadratic curves now appear in the PSD.** Partner
  logos drawn with quadratic curves (common in some SVG exporters) rendered in
  the PDF but vanished from the Photoshop file; they now come out identical in
  both.
- **Save works for files opened from Finder and for remembered masters.**
  ⌘S on a `.label` opened by double-click (or from the command line), and
  File → Save Master on a master picked from the library after a relaunch, no
  longer fail with "forbidden path". `.label` and `.master` files inside hidden
  folders (such as `~/.something/`) can now be opened and saved too.
- **Quitting asks about unsaved tabs.** Label Lab → Quit (`⌘Q`) now walks
  every tab with unsaved work through the Save / Discard / Cancel prompt,
  the same as closing the window, instead of quitting and losing the edits.
- **Save Master no longer overwrites another master's file after undo.**
  Undoing back past Open Master, a library pick, or Save Master As used to
  leave Save Master pointed at the newer master's `.master` file, so saving
  wrote the older master over it with no dialog. Save Master now asks where
  to save whenever the document's master is not the one that file belongs to.
- **An invalid barcode can no longer drop silently off the print.** A bad code
  saved into the master (by promoting it in the Save Master review) used to
  clear the error and export without the barcode. Export now checks the code
  each barcode actually prints, after any `{layer}` refs expand, and blocks
  with an error when it isn't valid. A label barcode like `{textId}` that
  expands to a valid UPC no longer shows a false error, and a typed invalid
  code is no longer added to the barcode's picker.
- **Bold and white-ink spans across several words survive wrapping.** A
  span like `**GOVERNMENT WARNING:**` or `_very hoppy double_` in a wrapped
  or justified text layer (including the rotated warning column) now keeps
  its style on every word, in the preview, PDF, and PSD, instead of printing
  literal `**` / `_` markers in the regular face.
- **PSD export no longer stretches textures and masks.** A texture or mask
  whose shape differs from the label page (a square image, for example) now
  lands in the Photoshop file cropped the same way as the PDF and preview,
  instead of stretched and shifted.
- **PSD strokes keep their width at any export DPI.** Text keylines, vector
  art, and QR strokes in an exported PSD now print at the same physical
  width as the PDF when Settings → Resolution is not 600 DPI. At 300 DPI a
  1.8pt keyline is 7.5px instead of a doubled 15px, matching the barcode
  halo.
- **Barlow Condensed text prints where the preview shows it.** Exported PDFs
  and PSDs now position text with the same letter spacing the file is drawn
  with, so centred Barlow Condensed lines stay centred, right-aligned lines
  no longer run past their margin, and mixed bold or white-ink runs no longer
  overlap. The preview draws that spacing too, so screen and print agree.
  Poppins labels are unchanged.
- **QR codes scan back non-ASCII text exactly.** Accented letters, symbols
  like `€` and `—`, and emoji in a QR layer are now encoded as UTF-8, so
  phones read the same text you typed instead of garbled characters or
  nothing at all. Plain ASCII QR codes (such as beer URLs) are unchanged.

## [0.1.70] - 2026-09-23

### Fixed

- **Selecting a layer no longer puts the cursor in its name field.** The
  inspector opens without taking focus, so Delete/Backspace removes the
  selected layer and the arrow keys nudge it, instead of quietly editing the
  layer's name.

## [0.1.68] - 2026-09-15

### Fixed

- **Untitled tabs load the last master without the last beer.** File → New
  Tab (`⌘N`) still opens onto the last master you applied — its layers and
  positions — but not that master's fill values or raster art, so the canvas
  is Untitled on bare stock instead of a previous beer name and its texture.

## [0.1.67] - 2026-09-07

### Changed

- **Black-and-white menu icons.** The in-window glyphs follow the menu text
  color, including Undo, Redo, and the View checks (Label, Mask, Can, Rulers,
  Guides). The macOS menu uses AppKit template images only, so they tint with
  the bar instead of drawing in color.

## [0.1.66] - 2026-09-07

### Changed

- Menu tests walk the same File/Edit/View table the app uses. No operator-visible
  change.

## [0.1.65] - 2026-09-07

### Added

- **Menu icons.** File and Edit items show a leading icon in the in-window
  menubar, and the macOS application menu uses matching template images
  where AppKit ships one.

## [0.1.64] - 2026-09-07

### Added

- **Headless generate from a master.** `npm run generate -- beer.master values.json out`
  fills a `.master` from JSON (one job or a batch), with `--variant`, `--asset`,
  `--set`, `--format`, and `--label`; `--inspect` prints the fill contract. The
  old texture/mask/config form still works.

### Changed

- The document title and export filename rule live in one place shared by the
  app and the CLI, so both name a label identically.

## [0.1.63] - 2026-09-06

### Fixed

- A new untitled document reopens the last master you applied, instead of
  always starting from the shipped Lolev template. The last-applied id is
  recorded only after the master bytes are stored, so a reload cannot miss
  them and fall back to Lolev.

- The desktop app can re-read `.master` files from disk (Open Master uses
  the native dialog and remembers the real path), so a restart finds the
  template you last used instead of falling back to the shipped one.

## [0.1.62] - 2026-09-06

### Added

- **Snapping to other layers, on both axes.** Dragging or resizing a layer now
  lines it up with every other layer's edges and middle, not only with the
  master's guides — and with the guides pulled off the rulers, which in turn
  snap to the layers. A group still snaps as a group, on its own bounds.

- **Alignment indicators.** The line a gesture caught is drawn from the layer
  being moved to the far end of whatever it lined up with: fuchsia for another
  layer, blue for a page guide. A badge alongside reads out the distance
  travelled while moving, and the width and height while resizing.

- **Arrow-key nudge.** Arrow keys move the selected layers one point, or ten
  with Shift held. Inert while typing or while a menu is open.

- **Promote every override at once.** Save Master's review offers a single tick
  for all of a label's overrides instead of one per row.

### Fixed

- A master saved or opened in a browser is remembered, so reopening a label
  finds the operator's own template instead of silently falling back to the
  shipped one. The desktop application always read the file from disk and is
  unaffected.

- Millimetre fields no longer lose precision: a value typed back exactly as
  shown now matches the template again, so its override can be cleared.

- Keyboard shortcuts and the arrow keys stand aside while a menu, dialog or
  dropdown is open, instead of acting on the label behind it.

- Text run controls (Header, Bold, White ink) no longer appear before the text
  is focused, where they could not act on anything.

## [0.1.61] - 2026-09-06

### Changed

- Show estimated characters per inch for the densest line of text at print size.

- Toggle uppercase for an entire text layer from the sidebar or on-canvas editing toolbar without losing its original capitalization.

- Choose Poppins or Barlow Condensed per text layer, with matching preview, printed-height measurements and exports.

- Set a minimum printed character height in millimeters and see the tallest letter or numeral, measured from the export fonts without decorative outlines. Point-size editing remains available.

- Choose millimeters or points for inspector positions and dimensions; font sizes remain in points.

- Display numeric controls at their editing precision, avoiding long decimal tails on imported text sizes.

- Group typography controls together in the right sidebar and move template field settings into an expandable section after appearance controls.
- Clarify spacing labels, keep field guidance visible, and enlarge override reset targets for easier use.

## [0.1.60] - 2026-09-06

### Added

- **A new colour scheme.** Warm neutrals with six accents — purple, pink,
  orange, yellow, green and cyan — each with a tint for small text and one
  for row backgrounds. Every committed pair is checked for AA contrast in
  both light and dark.
- **A variant is marked with an icon** in the version menu instead of an
  indent, so it reads as a version of the master above it.
- **Save Master now shows what it is about to write.** Every save opens a
  review listing each change: renames, added and removed layers, reordering,
  fill-contract edits, and edits made inside a variant. Cancelling writes
  nothing.
- **Your own edits can be folded into the template from that review.** Moving,
  restyling or resizing a layer is now this label's change, not the
  template's — the review offers each one for promotion, unticked, and only
  the ones you tick are written.
- **Fill fields can offer a list.** The Style field offers Lolev's styles and
  the Barcode field offers the eight tiers by name, filling their UPCs. Both
  still take anything typed, and a value you type joins the list — which the
  Save Master review shows before it reaches the file.
- The Layer inspector authors that list: a Title caption for the field, and
  the choices themselves.
- A QR or barcode value follows a field instead of being fixed text, so the
  Lolev QR is an ordinary editable setting rather than a hardcoded URL. (How
  that is authored changed again below — see the link editor.)
- Rotation now works on QR layers, matching text and barcodes.
- Clicking the pasteboard around the label deselects, which closes the
  inspector. Dragging a guide or removing one does not.

### Changed

- Toggle uppercase for an entire text layer from the sidebar or on-canvas editing toolbar without losing its original capitalization.

- **A QR code is edited as a link, not a template.** The inspector now asks
  for the URL and which field follows it, and makes that field safe for a
  link automatically — lowercased, with spaces and punctuation turned into
  dashes. Barcodes lose the token chips and the transform hint that came
  with the old template box.
- **Text fields are readable again.** The description field no longer paints
  a layer's artwork colours into the input, where gold and white were hard
  to read and white ink was invisible outright. White ink now shows as a
  dotted underline. Colours still appear on the label preview.
- **A layer's placeholder is drawn on the label only.** The field beside it
  no longer repeats it.
- **The master Select is now the version picker.** Variants are listed under
  their master, and the one you switch to is the one the canvas draws and the
  one a promotion is written into. The variant chips beside the Layers filter
  are gone, and New Variant moved into that menu.
- **Save Master As… now forks.** It mints a new master, rebinds the document
  onto it and writes the file, taking its name from the file you save as. The
  sidebar's "Duplicate as new master…" and its duplicate "Open Master…" button
  are gone — the File menu already had the latter.
- The Layers filter reads "Changed" and shows the layers this label has
  touched, replacing "Fillable only". Every layer is fillable now.
- Uppercase moved from the text layer to its Style, alongside Letter Spacing.
  A master authors it, a label turns it off through the ordinary style
  override with a reset badge, and the stored text keeps its typed case — so
  a name drawn as ULTRA JUICE still resolves `{name|slug}` to `ultra-juice`.
  Masters authored before the move are read unchanged.
- Opening the inspector no longer covers the artwork: the preview pane makes
  room for the sheet and the label recentres in what is left.
- The inspector's Enabled / Locked switches are ordinary labelled rows like
  every other control, and the panel has roomier padding. (The Fillable switch
  is gone entirely — see below.)

### Fixed

- A vocabulary field no longer forgets what you typed. Typing a barcode or a
  style and then clicking away kept the old value — only Enter or picking from
  the list committed it. Escape still cancels.
- Switching on a layer that only a variant adds no longer moves the version
  you are editing. The master Select silently retitled to that variant, and
  the next Save Master wrote every promotion into it instead of the template.
- A choice's value can be cleared and retyped. Emptying the box raised an
  error in the menu bar that stayed up, and the text sprang back.
- The Title you give a fill field is now shown above every field, not just the
  ones offering a list.
- Resizing a layer whose horizontal guide differs from its anchor keeps the
  opposite edge still, as the vertical axis already did.
- Dragging two layers at once no longer moves a layer bound to another one in
  the selection twice as far as the pointer.
- A multi-layer drag now snaps as a group, on the selection's own bounds,
  instead of re-spacing itself whenever the grabbed layer crossed a guide.
- Layers no longer jump when dragged across roughly a quarter and two-thirds
  of the way over the label — a drag no longer re-anchors the layer to the
  nearest guide as it passes.
- Switching from a variant back to the master hides that variant again.
- Editing a QR payload wrote the *expanded* URL back to the master, replacing
  the `{name|slug}` token with whatever beer name happened to be filled in.
  The template is now preserved separately from its expansion.
- The Rotation toggle no longer appears on image layers, where no backend
  honoured it.
- The QR URL slug and the export filename now share one machine-name rule
  instead of two copies that could drift.
- **Add choice** now adds a usable row. It used to submit a blank value, which
  the master rejects, so the whole edit was discarded and no row ever appeared.
  New rows arrive named "New choice", numbered when that name is taken.
- **Save Master As** now rebinds the open label onto the fork it just wrote.
  The label kept pointing at the master it was forked from, so saving the
  project afterwards recorded the original and reopening loaded that template
  instead of the fork.
- Promoting a cleared property into a variant now keeps it cleared. Clearing a
  wrap width on the label and promoting it into a variant restored the
  template's width, because a missing key in a variant means "inherit".
- A layer that a variant adds now shows reset badges for your own edits to it.
  Resizing Collab's Graphic logo, for instance, created a label override with
  no way to reset it from the inspector.

## [0.1.57] - 2026-09-05

- The inspector's Position section now has one control per axis: Horizontal
  guide (left / center / right) and Vertical guide (top / middle / bottom).
  Picking a guide snaps that edge of the layer onto it and turns X / Y into
  offsets from the guide. The separate Anchor, Edge and Detach controls are
  gone; a center guide is new. Layers positioned by an absolute X / Y still
  load and draw exactly as before, showing no guide until one is chosen.

- Layers can be resized on the preview from any corner or side of the
  selection frame: the grabbed edge follows the pointer and the opposite
  edge stays put. Images and barcodes stretch freely; hold shift to keep
  their proportions. QR codes always scale uniformly. Text layers resize
  their wrap width only, since type size is set in the inspector. Escape cancels a resize in
  progress, and the whole drag is one undo step.

## [0.1.56] - 2026-09-05

- Label Lab now quietly re-checks for a new release whenever its window regains
  focus, at most once every six hours, so an app left running for days notices
  releases without a relaunch. Nothing is downloaded until you choose Install.

## [0.1.54] - 2026-09-05

- Dragging a layer on the preview now moves every selected layer together.
  Only the grabbed layer snaps to guides; the others follow it exactly, so the
  group keeps its shape. Locked layers stay put.

- Dragging a selected row in the Layers list (or ⌥↑/⌥↓ on it) reorders every
  selected layer together as one block, keeping their relative order.

- A multi-selection shows a dashed group frame with a layer count on the
  preview, and every row in the group lifts while one of them is dragged in
  the Layers list, so moving several layers reads as one gesture.

## [0.1.53] - 2026-09-05

- Choosing “Check for Updates…” while an update is downloading now shows the
  download's progress instead of an empty dialog, and “Restart Now” reports a
  failed restart instead of doing nothing.

- Layers a variant changes (the ones marked with a dot) reorder among the
  master's layers again, by drag and by Alt+Up/Down; they had been grouped with
  the variant's own added layers.

- Also in this release, previously shipped but unlisted: drag layer names to
  reorder them with a drop-position indicator (keyboard reordering remains
  available with Alt+Up/Down); the range/add selection hint sits below the layer
  list, the divider below the master selector is gone, and the master selector
  is the standard shadcn Select with Open Master and Duplicate actions below it.

## [0.1.52] - 2026-09-05

- Show “Up-to-date” with a circular checkmark icon in the update status.

- Polish the update dialog: show the version jump (current → new) under the
  title, label the release notes “What's new”, and keep wrapped changelog
  bullets on one item. Install closes the dialog and shows a spinner with the
  download percentage in the lower status bar.

- Install updates without an immediate restart: the status bar then offers
  “Restart to finish”, and the macOS Label Lab menu's “Check for Updates…”
  becomes “Restart to Update”. Windows still restarts during install, since its
  installer closes the app.

- Make layer reordering smoother by updating its indicator only when the drop
  position changes. Moving guides reuses loaded images, and preview drawing,
  hit testing, and selection outlines share measured layer positions.

## [0.1.50] - 2026-09-05

- Show “Up to date” in the lower status bar after a successful update check,
  including after closing the manual check dialog.

## [0.1.49] - 2026-09-05

- Bind a layer to the top, left, right, or bottom of another layer. Bound layers
  follow their neighbor's size with an adjustable gap, including chained bindings.
  Dragging adjusts the gap; switching sides, unbinding, and removing the neighbor
  preserve the freed position. Existing “Bind below” files remain compatible.

## [0.1.48] - 2026-09-05

- Added left/right margin-guide bindings alongside top/middle/bottom. Horizontal
  and vertical bindings work together, follow margin changes, and keep adjustable
  offsets when dragged. Detaching preserves the layer's position.

## [0.1.47] - 2026-09-04

- Added a middle guide anchor: keep a layer vertically centered between the
  top and bottom margin guides as its content grows, with an adjustable offset.

## [0.1.46] - 2026-09-04

- Anchor a layer's top or bottom edge to its margin guide from the inspector,
  with an adjustable offset. Bottom-anchored text grows upward; dragging adjusts
  the offset, and detaching preserves position.
- Margin changes now save with the master and move guide-anchored layers in
  preview and exports.

## [0.1.45] - 2026-09-04

- Turning on a dimmed variant layer now activates its variant instead of
  accidentally disabling the layer and triggering a binding error. The power
  button reflects whether the layer is actually enabled in the current variant;
  undo restores both the variant and layer together.

## [0.1.44] - 2026-09-04

- Available desktop updates appear in the lower status bar without interrupting
  work. Click the version to review release notes and install; choosing Later
  keeps the update available from the bar, across tabs.

## [0.1.43] - 2026-09-04

- Masters now contain editable layers; variants store changes to those layers.
  One Layers list with a Fillable filter replaces the separate editing modes,
  Fields and Document panels. Every text layer supports rich multiline editing.
- Position any unlocked layer, or bind it below another so it follows growing
  text. Variant edits stay with the variant, including position changes.
- Preview, PDF and PSD exports share layer placement. Existing master and label
  files convert on open; newly saved files use format version 3.

## [0.1.42] - 2026-09-04

- Presets are gone: the saved beer-style and barcode lists, the "Saved
  styles…" / "Saved barcodes…" pickers in the inspector, and File → View /
  Import / Export Presets. A master is the saved style, and a barcode is
  typed on its layer. Document Settings (corner radius, edge softness,
  resolution, bleed) and saved color swatches now live in the app's own
  per-machine storage; on the first launch after this update they start from
  the defaults once.
- The preview has three views instead of five: Label (1), Mask (2) and Can
  (3). The separate Rendered flat-label view is gone, and the four-pack is a
  1 / 4 count switch in the Can view's toolbar rather than a view of its own.
- View has two toggles instead of seven: Rulers (R) and Guides (G). Guides
  shows the trim line, the margin and center guides and the manual guides
  together; the separate Bleed Lines, Margin / Center / Manual Guides and
  Clear Manual Guides items are gone. A manual guide is removed with the ×
  that appears in the ruler when you hover it (dragging it back onto the
  ruler and Delete still work).

## [0.1.41] - 2026-08-29

- Internal cleanup of the new master-container and PSD collab code (shared
  packing helpers, one raster-drawing rule, parallel export decodes). No
  visible behavior change; picking a library master no longer reads its file
  twice.

## [0.1.40] - 2026-08-29

- A saved `.master` now carries its template art: the texture, the metallic
  mask, and any master-owned image layers' files travel inside the master, so
  a new label from a master needs nothing re-dropped. Labels keep their own
  embedded art when they have it (a label's art always wins), and `.master`
  files saved by earlier versions still open unchanged.

## [0.1.39] - 2026-08-29

- PSD exports now include the Collab partner art: a "Collab" layer group with
  the lead-in text and both partner logos, on the art plate and (as a
  white-ink footprint) on the mask plate. Previously the exported PSD of a
  Collab label silently omitted the partner logos entirely.

## [0.1.38] - 2026-08-28

- Fill mode no longer shows variant checkboxes. Labels that already have a
  variant enabled keep its fields, artwork, and saved values unchanged.

## [0.1.37] - 2026-08-27

- Design mode now edits the master — the shared core every label inherits —
  instead of the label in front of you. Restyle the name, move the QR, lock
  the logo, switch a layer off: it applies to every label made from that
  master from now on. For a one-off, pick or create a variant from the new
  "Editing" selector in the Design sidebar and the change is recorded there
  instead, ready to enable whenever you need it; properties a variant changes
  are badged, and each can be reset back to the master. Masters save and open
  as `.master` files and register themselves in the library, so a label can
  find its master again — or be re-aimed at another one, with anything that
  does not carry over kept on a bench rather than dropped. Any layer with
  editable content can be made fillable from the inspector, and a layer added
  in Design mode now belongs to the master rather than to the one label in
  front of you.
- Collab is no longer a special case. It is an ordinary variant carrying the
  two partner logos, which you fill from the field list like anything else and
  switch on and off from the same checkbox every variant gets. The lead-in
  line above them stays fixed template art. Labels saved with the old collab
  switch open with the variant already on and look exactly as they did.
- Fixed: a layer added in Design mode could not really be edited. Dragging,
  restyling, renaming, locking or deleting one appeared to work and then
  silently reverted, and deleting was impossible — the layer came straight
  back. Reorder arrows could also be shown for moves that did nothing.
- Fixed: edits to the built-in Lolev master were lost when a label was
  reopened, even after saving the master to a `.master` file. A saved master
  on disk now wins over the built-in one, as it always should have.
- Fixed: editing a beer name, ABV or other fillable text directly on the
  canvas in Design mode reverted, and wrote that one label's text into the
  master, where every other label would have inherited it.
- Fixed: a duplicated master could not be saved, and a label pointing at one
  could not be reopened afterwards.
- Fixed: opening a `.master` whose variant added an unrecognised layer crashed
  the whole sidebar.
- Fixed: custom barcodes printed wrong. The human-readable digits overprinted
  the bottom of the bars instead of sitting in the space reserved below them,
  the white-ink plate extended twice as far past the ink as intended, and a
  UPC-A or EAN-13's outer digits were not counted in its width — so a
  right-aligned one could push its check digit off the trim edge. Custom
  barcode layers on existing labels shift as a result; Code 128 is unaffected.
- Fixed: a custom image layer whose artwork had not loaded still stamped a
  solid white-ink rectangle into the exported PSD, under artwork that never
  printed.
- Fixed: replacing a field image left the old one behind, growing every
  `.label` saved afterwards; and dropping a damaged image failed silently
  instead of reporting the error.
- The layers panel now lists front to back — the layer you'd click on top
  sits at the top of the list — instead of back to front. The up arrow on a
  custom layer now moves its row up the list as well as forward, and the
  down arrow moves it down as well as back, so the arrows finally point the
  way the rows move.
- A custom layer's name can now be renamed right in the layers panel —
  double-click it, same as a built-in layer — instead of only from the Name
  field in the inspector.

## [0.1.36] - 2026-08-27

- The layers panel now lists the label's real layers in drawing order, in one
  flat list, instead of the fixed Beer / Collab / Template groups. Each layer
  is declared by the master, so a layer can be renamed, switched off, or
  locked there rather than being hardwired into the app — the wordmark is now
  "Brand", and the government warning ships locked. The collab block is no
  longer a special section with its own switch: its three layers belong to the
  Collab variant and appear when it is enabled, marked with a Collab badge
  while it is off. Custom layers can be moved forward and backward in the
  stack.

## [0.1.35] - 2026-08-27

- "Variation" is now called **Variant** throughout — the Collab checkbox, the
  data model, and the `.label` file format, which stores the enabled variants
  under a renamed key. A `.label` saved before this release still opens, but
  its enabled variants are forgotten and need re-checking once. No other
  behavior changed.

## [0.1.34] - 2026-08-27

- The layers panel's empty Custom group now reads just "No custom layers".

## [0.1.33] - 2026-08-27

- The Design/Fill control moved from the top menubar row to the right end of
  the preview toolbar at the bottom of the window, beside the view readouts.
  No behavior change — same two buttons, same keyboard/palette commands.

## [0.1.32] - 2026-08-27

- Design mode can now add layers: text, image, barcode (UPC-A, EAN-13,
  Code 128, with human-readable digits and a show/hide knob), and QR
  (square/rounded/dots; error correction defaults to M, with a warning when
  a Code 128 module is set too narrow to scan). Barcode and QR payloads can
  be built from label fields with a chip-based format editor and live
  preview. Custom image layers now actually render — their bytes travel
  inside the `.label` file — and the PSD exports carry every custom layer
  plus the square/rounded QR styles they previously dropped. Custom text
  layers support bold and letter-spacing; image hit areas now match portrait
  artwork exactly.

## [0.1.31] - 2026-08-27

- Labels now run on a master + variations + values model. A new Design/Fill
  control (Fill is the default) shows fillers just the label, a field list,
  and variation checkboxes — the collab switch is now the shipped Collab
  variation. Files save in a slimmer v2 `.label` format recording the master,
  enabled variations, and values; existing `.label` files still open exactly
  as before, and re-saving upgrades them. The app keeps a library index of
  where `.master` files live; the Lolev master ships built in.

## [0.1.30] - 2026-08-27

- Custom text and image layers: a label file can now carry extra layers that
  draw in the 2D preview and both print PDFs, positioned by left/center/right
  and top/bottom anchors so alignment survives content changes. Drag them
  anywhere on the label; dragging near a safe-area guide snaps to it (and
  the highlight shows which guide engaged). A new Lock toggle on movable
  elements — including the laurel and collab logos — makes them inert to
  dragging. There is no UI to add custom layers yet, so existing labels are
  unaffected; custom image layers position but do not paint until image
  assets are wired up in a later release.

## [0.1.29] - 2026-08-27

- More groundwork for masters and variations: EAN-13 and Code 128 barcode
  encoders (verified against the published symbol tables), a barcode
  geometry that can draw any symbology, QR style options (square, rounded,
  or the current dots look) with a selectable error-correction level, and
  validation for the new code types. Nothing in the app calls any of it
  yet — no visible or behavioral change in this release.

## [0.1.28] - 2026-08-27

- Groundwork for masters and variations: a new internal data model that can
  describe a label template (master), stackable named overrides (variations),
  fillable fields with validation, derived text like QR URLs, and a slimmer
  `.label` format that can be re-aimed at a different master. Nothing in the
  app uses it yet — no visible or behavioral change in this release.

## [0.1.27] - 2026-08-26

- Wide keylines no longer eat small glyph features in the preview. A period,
  the dot on an i, and the counters of characters like % and 8 were showing
  white bites out of their outline — the on-screen renderer's stroke leaves
  unpainted cavities where a wide outline folds over itself, which the
  exported PDFs already worked around. The preview and the 3D views now use
  the same remedy, so what is on screen matches the printed plate. The PDFs
  and the PSD were never affected.
- Editing the ABV on the preview no longer leaves a gap between the number
  being typed and "% alc by vol": the field is measured with the same metrics
  the artwork is drawn with instead of guessing a digit's width, so the unit
  sits where the finished render puts it.

## [0.1.26] - 2026-08-26

- No behaviour changes. This release only adds automated coverage for the
  description editor's on-screen formatting — the part that turns bold and
  white-ink markers into styled text and back again — so the two ways it once
  lost those markers while typing cannot come back unnoticed.

## [0.1.25] - 2026-08-26

- Backgrounds now accept WebP alongside PNG and JPEG, by drop or file picker.
  A WebP is decoded and kept as PNG in the project and both PDFs, since the
  PDF embed handles PNG and JPEG only. The mask is still PNG-only, so a WebP
  dropped on the mask half of the chooser lands on the background.

## [0.1.24] - 2026-08-26

- Opening several .label files at once from Finder no longer drops all but
  the last one — each file gets its own tab.
- Hiding a collaboration logo no longer removed the "A collaborative project
  with" lead-in from the exported PDF while the preview kept showing it. The
  lead-in now follows its own eye in both.
- The 2D preview rasterizes at the density it is actually displayed at
  instead of oversampling past it, and releases that density when you zoom
  back out — noticeably less work per keystroke.
- "Open With" on a non-.label file is now ignored instead of surfacing an
  open error, and a .LABEL file opens like a .label one.
- Fresh installs get their seed preset library back (styles and Tier
  barcodes) — an accidental dev-server writeback had emptied it.
- A failed file open no longer permanently blocks re-opening that file, and
  a project saved under a new name no longer intercepts opens of its
  original file.
- An upload or export failure now stays in the error strip until it is
  actually resolved, instead of vanishing on the next keystroke; failures
  while a 3D view is rebuilding its textures now reach the strip too.
- The preview no longer renders distorted after changing bleed at maximum
  zoom, and tracked text renders correctly on macOS WebViews older than
  Safari 17.4.
- Internal: launching by file no longer crashes on non-Unicode command-line
  arguments; the font family parameter is now required through the canvas
  backend; the collab slot envelopes have one shared spelling between
  placement and hit-testing.

## [0.1.23] - 2026-08-26

- Double-clicking the description on the 2D preview now edits it in place
  over the artwork with a compact floating toolbar, instead of opening a
  panel that duplicated the field.

## [0.1.22] - 2026-08-25

- Internal: font pipeline is config-driven internally; typeface choices
  arrive with font sourcing.

## [0.1.21] - 2026-08-25

- Drag the laurel and collab logos vertically on the 2D preview; one undo
  step per drag.

## [0.1.20] - 2026-08-25

- Internal: the PSD builder now places layers from the shared display list
  instead of computing its own layout; exported PSDs are byte-identical.

## [0.1.19] - 2026-08-25

- The preview now renders directly on canvas from the shared display list —
  2D updates land per keystroke with no debounce, in-place editing hides the
  edited element instantly, and the 3D views texture from the same plates.
  PDFs and PSDs are built only on export; exported files are unchanged.

## [0.1.18] - 2026-08-25

- Internal: the shared display list now covers the whole label (laurel, QR,
  collab logos, barcode), and a new canvas renderer draws both plates from
  it — groundwork for the direct-canvas preview, behind a dev-only flag.
  Exports are unchanged; a parity harness (npm run parity) checks the two
  renderers against each other.

## [0.1.17] - 2026-08-25

- Internal: text placement is now computed once (a shared display list)
  and consumed by both the PDF renderer and click-target hit-testing,
  groundwork for the direct-canvas preview. No visual or output changes
  intended.

## [0.1.16] - 2026-08-25

- Double-clicking any editable text on the 2D preview — beer name, style,
  ABV, description, volume, info line, or store cold — now edits it in
  place: the label re-renders live as you type, in the element's true style.
  The description opens the same WYSIWYG field as the sidebar over its block
  (buttons on top of the field; markdown only behind its "Edit as Markdown"
  toggle), and the rotated info / store-cold lines edit in a small field at
  the element. Enter or clicking away ends the edit (one undo step for the
  whole session), Escape restores the old text. The ABV editor accepts only
  the number — its "% alc by vol" tail stays fixed.

## [0.1.15] - 2026-08-25

- Fixed hidden tabs reverting the shared DPI and bleed settings during
  background re-renders, which could skew rulers, size readouts, and exports
  until the active tab refreshed.
- Typing the beer name no longer re-renders the whole editor twice per
  keystroke to retitle the tab.
- Double-clicking a .label file twice in quick succession now focuses the tab
  already opening it instead of opening the same file in two tabs.
- Closing the window right after changing Document Settings no longer loses
  that change — the pending save completes before the window closes.

## [0.1.14] - 2026-08-25

- Fixed the preview losing its image with "Preview asset bytes were not sent
  to the worker" when switching back to a tab while several tabs are open.
- Tab and window titles now always show the beer name as typed ("Untitled"
  while blank), instead of switching to the saved file's name after Save.

## [0.1.13] - 2026-08-25

- Update dialog polish: release notes render with styled headings and bullets
  instead of raw markdown text, the release date sits next to the version in
  the header, the download shows a themed progress bar with "X MB of Y MB",
  and a manual update check shows a spinner while it looks for a release.
- Switches match the current shadcn look — larger track and thumb — and turn
  royal blue when on instead of purple.
- The document Settings layer now uses a gear icon.
- Presets persist in the browser: a build with neither the desktop backend nor
  the dev server now saves the library to localStorage instead of losing it.
  Desktop and dev storage are unchanged.

## [0.1.12] - 2026-08-24

- No user-visible changes: hardening around workspace tabs. The rules for
  where an opened file lands, tab titles for unusual paths, and the OS
  file-open queue are now pinned by unit tests (including the app's first
  Rust tests), with small internal refactors to make them testable.

## [0.1.11] - 2026-08-24

- Workspace tabs: several .label projects can be open at once in one window,
  each in its own tab with its own undo history, unsaved-changes state, and
  save target. ⌘N opens a new tab and ⌘W closes one; closing a tab (or the
  window) with unsaved work asks Save / Discard / Cancel per tab.
  Double-clicking a .label file now opens it in a new tab — or focuses the
  tab that already has it — instead of replacing the current document.
  Works in the browser build too. Several files opened at once (or in quick
  succession) each get their tab — none are dropped — and uppercase .LABEL
  extensions open correctly on Windows and Linux.

## [0.1.10] - 2026-08-24

- Label Lab now runs on Windows and Linux: releases add a Windows installer
  (setup.exe) and a Linux AppImage built for Debian 13 "trixie" and newer,
  both with the same automatic updates as macOS. Double-clicking a .label
  project opens it in the app on every platform — including into an
  already-running window.

## [0.1.9] - 2026-08-24

- Wide text outlines in Label Lab previews now close cleanly around punctuation
  and other tiny glyphs, matching Photoshop at the dynamically selected stroke
  width instead of leaving white cavities. Print geometry is unchanged.

## [0.1.8] - 2026-08-24

- Zoomed 2D previews now redraw from the PDF at the current zoom and display
  density, keeping small punctuation and fine stroke details crisp instead of
  stretching a low-resolution bitmap. Preview memory remains capped at a
  600-DPI-equivalent canvas.

## [0.1.7] - 2026-08-24

- Text outlines now render as true strokes instead of stacked offset copies,
  fixing white gaps inside the outline around small glyph features — dots on
  i and ü, the counters of % — and the subtly scalloped outline edge. Applies
  to every stroked text element and the barcode digits' halo; barcodes still
  scan (verified by decoding the rendered pixels).

## [0.1.6] - 2026-08-19

- Default save and export filenames are now machine-friendly slugs of the
  beer name — lowercased with spaces and punctuation turned to dashes, the
  same rule the QR code URL uses ("Peregrine Falcon" saves as
  peregrine-falcon.label / .pdf / .psd).
- Internal cleanup of the menu wiring and the project-open pipeline following
  review; opening a project behaves exactly as before, including the quiet
  retries for files that fail their first read.

## [0.1.5] - 2026-08-18

- Restored Cut, Copy, Paste, and Select All in the desktop app, including the
  standard keyboard shortcuts while editing any text field.

## [0.1.4] - 2026-08-11

- Registered the .label file type with macOS: double-clicking a project in
  Finder (or Open With / dropping it on the Dock icon) now opens it in Label
  Lab, including while the app is already running, and Save rewrites the
  opened file.
- Made the stack nudge apply only while Collab is enabled: turning Collab off
  returns the laurel to its default position, while the saved nudge value is
  kept for the next collab release.

## [0.1.3] - 2026-08-11

- Fixed Save Project As and file exports in the desktop app so they open the
  native Save dialog instead of behaving like browser downloads.
- Made Save Project reuse the file chosen by Save As for later edits.

## [0.1.2] - 2026-08-11

- Matched barcode white-ink stroke corners to the rounded artwork and PSD
  strokes, removing small mask overhangs at bar and digit corners.

## [0.1.1] - 2026-08-11

- Added New Project with an unsaved-changes confirmation, a standard keyboard
  shortcut, and a clean document/history reset.
- Restored full-window and inspector-field image drops in the packaged desktop
  app.
- Added independent white/metallic layer assignments for outer strokes,
  defaulting every stroke to white/non-metallic with matching PDF and PSD mask
  output.
- Changed mask handling: uploaded masks are embedded in the mask PDF exactly
  as authored (no more recoloring or palette validation), the 3D preview now
  detects foil by brightness so any ink color works, and the default foil
  edge softness is now 0.

## [0.1.0] - 2026-08-11

- Added the first Label Lab desktop release for Apple Silicon and Intel Macs.
- Added signed in-app updates backed by a public update feed while keeping source
  code and installer releases private.
