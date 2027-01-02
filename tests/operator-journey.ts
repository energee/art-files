import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { build, preview, type PreviewServer } from "vite";
import { expect } from "vitest";

export interface OperatorBrowser {
  directory: string;
  close(): Promise<void>;
  context(): Promise<{ context: BrowserContext; errors: string[]; external: string[] }>;
  open(context: BrowserContext): Promise<Page>;
  download(page: Page, label: string): Promise<{ path: string; name: string; bytes: Uint8Array }>;
}

/** The real Vite entry point, never an injected editor or a user's profile. */
export async function operatorBrowser(): Promise<OperatorBrowser> {
  const directory = mkdtempSync(join(tmpdir(), "captiva-operator-"));
  let server: PreviewServer | undefined;
  let browser: Browser | undefined;
  const close = async () => {
    try { await browser?.close(); }
    finally {
      try { await server?.close(); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    }
  };
  try {
    const root = fileURLToPath(new URL("..", import.meta.url));
    // Build once, outside any page deadline. Every journey starts against
    // the same production chunks, including the real export workers.
    const config = {
      root, configFile: join(root, "vite.config.ts"), cacheDir: join(directory, "vite"),
      build: { outDir: join(directory, "app"), watch: null },
      server: { watch: null }, logLevel: "error" as const,
    };
    await build(config);
    server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0, open: false } });
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined),
    });
    const origin = new URL(server.resolvedUrls!.local[0]).origin;
    let downloads = 0;
    return {
      directory, close,
      async context() {
        const context = await browser!.newContext({
          viewport: { width: 1280, height: 800 }, locale: "en-US", reducedMotion: "reduce",
          acceptDownloads: true, serviceWorkers: "block",
        });
        const external: string[] = [];
        // Exercise the shipped input/download fallback, as in Safari/Firefox.
        // Only platform capabilities change; application code and storage do not.
        await context.addInitScript(() => {
          Reflect.deleteProperty(window, "showOpenFilePicker");
          Reflect.deleteProperty(window, "showSaveFilePicker");
        });
        await context.route("**/*", route => {
          const url = new URL(route.request().url());
          if (url.origin === origin) return route.continue();
          external.push(url.href);
          return route.abort("blockedbyclient");
        });
        const errors: string[] = [];
        context.on("page", page => {
          page.setDefaultTimeout(15_000);
          page.on("pageerror", error => errors.push(error.message));
        });
        return { context, errors, external };
      },
      async open(context: BrowserContext) {
        const page = await context.newPage();
        // A late font needn't delay an already interactive document.
        await page.goto(origin, { waitUntil: "commit" });
        await page.getByRole("combobox", { name: "Master", exact: true }).filter({ hasText: "Starter" }).waitFor();
        return page;
      },
      async download(page: Page, label: string) {
        const [download] = await Promise.all([page.waitForEvent("download"), command(page, label)]).catch(async error => {
          const evidence = process.env.CAPTIVA_OPERATOR_EVIDENCE_DIR;
          if (evidence) {
            mkdirSync(evidence, { recursive: true });
            await page.screenshot({ path: join(evidence, "failed-download.png") });
          }
          const feedback = await page.locator('[role="dialog"]:visible, [role="alert"]:visible, [data-sonner-toast]:visible, [data-export-status]:visible').allTextContents();
          throw new Error(`${label} did not produce a download. Visible feedback: ${feedback.join("\n")}`, { cause: error });
        });
        const folder = join(directory, `download-${++downloads}`);
        mkdirSync(folder);
        const path = join(folder, download.suggestedFilename());
        await download.saveAs(path);
        expect(await download.failure()).toBeNull();
        return { path, name: download.suggestedFilename(), bytes: new Uint8Array(readFileSync(path)) };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function command(page: Page, label: string) {
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Type a command…").fill(label);
  // The shortcut is a separate child of the item, not part of its value.
  const item = page.locator(`[data-slot="command-item"][data-value$=${JSON.stringify(` ${label}`)}]`);
  await item.waitFor({ state: "visible" });
  // Commands can stay disabled while an opened document finishes loading.
  // Observe availability, without reissuing the command or bypassing its guard.
  await expect.poll(() => item.getAttribute("aria-disabled"), {
    timeout: 15_000, message: `${label} must become available in the command palette`,
  }).toBe("false");
  await item.click();
  await page.getByPlaceholder("Type a command…").waitFor({ state: "hidden" });
}

export async function openFile(page: Page, label: "Open Label…" | "Open Master…", path: string, expectedError?: string) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), command(page, label)]);
  await chooser.setFiles(path);
  if (expectedError) {
    await page.getByText(expectedError, { exact: false }).waitFor();
  } else if (label === "Open Label…") {
    // Setting the input only starts the read. The selected file-stem tab is
    // published after document/asset adoption, unlike the provisional layer
    // list, which can still belong to the startup master.
    await page.getByRole("tab", {
      selected: true, name: basename(path).replace(/\.label$/i, ""), exact: true,
    }).waitFor();
    await page.getByRole("status").filter({
      hasText: "Loading file… Wait before saving or exporting.",
    }).waitFor({ state: "hidden" });
  }
}

async function editLayer(page: Page, id: string) {
  await page.locator(`[data-layer-id=${JSON.stringify(id)}]:visible [data-slot="sidebar-menu-button"]`).click();
  const selector = `[id=${JSON.stringify(`${id}-content`)}]`;
  const content = page.locator(`${selector}:visible`);
  if (await content.getAttribute("data-slot") !== "button") return content;
  const label = await content.getAttribute("aria-label");
  await content.click();
  // The T control opens the real on-label editor. If no preview box is
  // available, the application itself supplies an inspector field instead.
  return page.getByRole("textbox", { name: label!, exact: true })
    .or(page.locator(`${selector}:is(input,[contenteditable=true]):visible`));
}

export async function fillLayer(page: Page, id: string, value: string) {
  const field = await editLayer(page, id);
  await field.fill(value);
  // Escape finishes an on-label session, keeping the edit.
  await field.press("Escape");
  await page.getByRole("combobox", { name: "Master", exact: true }).focus();
}

export async function expectLayer(page: Page, id: string, value: string) {
  const field = await editLayer(page, id);
  await expect.poll(async () => await field.getAttribute("contenteditable") === "true"
    ? field.innerText() : field.inputValue()).toBe(value);
  await field.press("Escape");
}

/** Observe committed snapshots without creating records or importing app code. */
export async function recoverySnapshots(page: Page): Promise<{ bytes: number[] }[]> {
  return page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(db => db.name === "labellab")) return [];
    return new Promise<{ bytes: number[] }[]>((resolve, reject) => {
      const request = indexedDB.open("labellab");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("recovery", "readonly");
        const records = tx.objectStore("recovery").getAll();
        tx.oncomplete = () => {
          db.close();
          resolve(records.result.flatMap(record => record?.bytes
            ? [{ bytes: Array.from(record.bytes as Uint8Array) }] : []));
        };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  });
}
