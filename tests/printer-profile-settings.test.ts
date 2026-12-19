// @vitest-environment happy-dom
// printer-profile-settings.test.ts — the printer profile selection in saved
// render settings.
import { afterEach, expect, it } from "vitest";
import { activePrinterProfile, DEFAULT_RENDER, loadRenderSettings, saveRenderSettings, setCmykPdf } from "../src/settings";

afterEach(() => { localStorage.clear(); setCmykPdf(false); });

it("persists only profile metadata and remembers it while Original is selected", () => {
  localStorage.setItem("labellab.render", JSON.stringify({
    ...DEFAULT_RENDER,
    printerProfile: { id: "press-a", name: "Press.icc", bytes: [1, 2, 3], extra: true },
  }));
  const settings = loadRenderSettings();
  expect(settings.printerProfile).toEqual({ id: "press-a", name: "Press.icc" });
  expect(settings.cmykPdf).toBe(false);
  saveRenderSettings(settings);
  expect(JSON.parse(localStorage.getItem("labellab.render")!).printerProfile).toEqual({ id: "press-a", name: "Press.icc" });
  saveRenderSettings({ ...settings, printerProfile: undefined });
  expect(loadRenderSettings().printerProfile).toBeUndefined();
});

it.each([null, "press", {}, { id: "", name: "Press.icc" }, { id: "press", name: 5 }, { id: 5, name: "Press.icc" }])(
  "ignores malformed persisted profile metadata: %j", (printerProfile) => {
    localStorage.setItem("labellab.render", JSON.stringify({ ...DEFAULT_RENDER, printerProfile }));
    expect(loadRenderSettings().printerProfile).toBeUndefined();
  },
);

it("publishes a printer profile only while CMYK PDF conversion is enabled", () => {
  const profile = { id: "press-a", name: "Press.icc" };
  setCmykPdf(true, profile);
  expect(activePrinterProfile).toBe(profile);
  setCmykPdf(false, profile);
  expect(activePrinterProfile).toBeUndefined();
  setCmykPdf(true);
  expect(activePrinterProfile).toBeUndefined();
});
