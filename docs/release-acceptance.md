# Captiva release candidate: operator acceptance

Record the build identifier, installer SHA-256, OS and architecture, reviewer, date and evidence directory. Use a fresh profile and **copies** of a production master, two labels that share it, one imported font, art, a mask and a known approved proof. Keep an untouched backup outside the test folder. Record pass, fail or not tested for each platform; attach the input and output that exposed a failure.

## Install and reopen

- [ ] Start with a clean install, then separately test an upgrade from the last installed release. Confirm the expected version, preferences, master library and recent files. Open a label with spaces and accents in its name from the OS, then open another while Captiva is running.
- [ ] Check the signature and installer on the target computer. On macOS verify the DMG, copy out the application, eject the image, check the app signature, Gatekeeper and notarization. On Windows check Authenticode and the NSIS install including WebView2. On Linux run the AppImage on the supported distribution. Record unsigned or ad-hoc artifacts as such, never as trusted distribution builds.
- [ ] For an updater candidate, verify an update signed for the test installation is accepted and a changed payload rejected. Run against an isolated feed, not the public update channel. Confirm relaunch opens the newer build without changing existing documents.

## Save, protect and recover

- [ ] Reopen older labels with their masters. Compare text, artwork, layer order, fonts, guides, codes and print settings. Save copies, quit and reopen. Keep the originals: older releases can drop approvals and font data on resave.
- [ ] Open independent copies of the editor on the same test file where supported. Save a change in one, then attempt a conflicting save in the other. Cancel, verify the first file is intact, and save the second draft under a different name. Repeat for a shared master and a change made while the overwrite prompt is open.
- [ ] Revoke write access. A failed save must keep the edit and allow Save As. Force-quit with a saved label and an untitled draft both edited; restore both, verify the files on disk were not changed, then save and reopen.
- [ ] Replace a crashed tab's original with different contents but the same timestamp. Restore the draft and confirm Save asks for a destination. Repeat with the unchanged original and verify Save remains bound.
- [ ] Interrupt a desktop save. Cancel **Resume save**, verify the original still opens, then save the draft. For an active lock, save a separate copy and check both documents independently.
- [ ] Rename a layer and change a fill in one label. Check that the other label and master do not change. Promote only the intended change; leave artwork unchecked. Confirm the impact list, accept the update on the other label and check its private edits. Test undo, redo and a previous master revision.
- [ ] In Master Library, scan the test folder, filter usage, inspect a revision and return to the scan. Cancel a restore. Repair a moved link to a new copy and check both originals.

## Inspect and print

- [ ] Switch between Label, Mask, Rendered, Can and Four-pack. Return after backgrounding and a display sleep. Check the right document is shown without blank or stale artwork.
- [ ] Using only the keyboard, navigate tabs, rename a layer, correct an invalid value, open the palette and cancel a dialog. Repeat at a narrow width and short height. Check focus, readable errors, reachable actions and that no command edits the canvas behind a dialog.
- [ ] Approve a proof, save the label, reopen and compare the original ZIP. Expect no changed pixels. Change only White Ink and check that both the overview and isolated ink show the change while process art is unchanged. Check linked pan/zoom, wipe endpoints, and separate art/mask PDFs. Comparing must not approve or save the edit.
- [ ] Review a batch with two valid labels and a damaged one. Check the ZIP contains only the successful PDFs in distinct folders and leaves source files and open drafts untouched. Transfer a portable ZIP to a clean profile and check fonts and art travel with it.
- [ ] Run the [printer handoff checks](../README.md#check-a-printer-handoff) against the job specification. Inspect each process and White Ink separation, trim, bleed, overprint and embedded fonts. Scan UPC and QR from a physical proof at print size. Obtain printer approval independently of the screen comparison.

## Decide

- [ ] Match the [overnight report](../README.md#check-a-release-candidate) to the build under review. Require eight usable hours, no hangs or verification failures, and consistent output per label. Review peak and post-return memory, slow preview returns and export times. Repeat after a relevant build change.
- [ ] Record platform results, unresolved warnings and the operator's decision. Hold on lost edits, mismatched print output, unverified installer trust or missing required evidence. Acceptance is not authorization to publish.
