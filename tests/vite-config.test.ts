import { loadConfigFromFile } from "vite";
import { expect, it } from "vitest";
import tauri from "../src-tauri/tauri.conf.json";

// Read effective options, not comments or the spelling of the config object.
const loaded = await loadConfigFromFile({ command: "serve", mode: "development" });
if (!loaded) throw new Error("No Vite configuration found");

it("refuses a port change that would leave Tauri loading another dev session (#107)", () => {
  expect(loaded.config.server).toMatchObject({
    port: Number(new URL(tauri.build.devUrl).port), strictPort: true,
  });
});

it("limits discovery to this checkout's tests, not nested worktrees", () => {
  expect(loaded.config).toMatchObject({ test: { dir: "tests" } });
});
