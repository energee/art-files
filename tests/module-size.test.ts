// module-size.test.ts — issue #433: the modules split by operation family
// stay under the 750-line budget the production-readiness audit set, so a
// split cannot quietly grow back into one file. Each split module is listed
// with the siblings that now hold its code; add a module and its parts here
// when its own split lands. App.tsx only connects its parts, so its own
// budget is far smaller.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MAX_LINES = 750;
/** App.tsx calls the editor's parts and draws the frame around them: room for
 *  a new part's calls, not for its logic. Two earlier splits left App.tsx at
 *  2,366 and 2,606 lines, and with no limit here it grew back to 3,268. */
const APP_MAX_LINES = 350;
const SPLIT = [
  "src/model/edit.ts",
  "src/model/editRecords.ts",
  "src/model/editLayers.ts",
  "src/model/editGestures.ts",
  "src/model/editVariants.ts",
  "src/model/editLabel.ts",
  "src/model/editSave.ts",
  "src/components/LayerInspector.tsx",
  "src/components/LayerInspectorControls.tsx",
  "src/components/LayerInspectorSections.tsx",
  "src/components/LayerInspectorTemplate.tsx",
  "src/components/PreviewCompare.tsx",
  "src/components/previewOverlay.ts",
  "src/components/InPlaceRichField.tsx",
  "src/components/InPlacePlainField.tsx",
  "src/components/StatusBar.tsx",
  "src/useLabelArt.ts",
  "src/components/LayerContent.tsx",
  "src/useLayerGestures.ts",
  "src/useEditorPanels.ts",
  "src/components/SettingsPage.tsx",
  "src/useEditorToasts.ts",
  "src/useDocumentEdits.ts",
  "src/useLayerSelection.ts",
  "src/useLabelProblems.ts",
  "src/usePreviewView.ts",
  "src/useLabelFonts.ts",
  "src/useLayerEdits.ts",
  "src/usePreviewLayers.ts",
  "src/useCanScene.ts",
  "src/useMasterFile.ts",
  "src/useMasterLibrary.ts",
  "src/useMasterSave.ts",
  "src/useLabelPersistence.ts",
  "src/useOpenLabel.ts",
  "src/components/MasterDialogs.tsx",
  "src/useEditorCommands.ts",
  "src/useEditorKeys.ts",
  "src/components/EditorSidebar.tsx",
  "src/components/EditorHeader.tsx",
  "src/components/PreviewPane.tsx",
  "src/components/InspectorSheet.tsx",
];

const lineCount = (file: string) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8").trimEnd().split("\n").length;

describe("split modules stay under the line budget (#433)", () => {
  for (const file of SPLIT) {
    it(`${file} is at most ${MAX_LINES} lines`, () => {
      expect(lineCount(file)).toBeLessThanOrEqual(MAX_LINES);
    });
  }
  it(`src/App.tsx is at most ${APP_MAX_LINES} lines`, () => {
    expect(lineCount("src/App.tsx")).toBeLessThanOrEqual(APP_MAX_LINES);
  });
});
