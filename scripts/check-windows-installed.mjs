// Runs only on Windows, against the NSIS-installed release executable.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { archiveDocument, valueText, verifyExport } from './windows-journey-evidence.mjs';

assert.equal(process.platform, 'win32', 'This gate requires the installed Windows application');
assert(process.env.CAPTIVA_WINDOWS_EXE, 'CAPTIVA_WINDOWS_EXE is required');
assert(process.env.CAPTIVA_WINDOWS_ROOT, 'Run through run-windows-installed.ps1 for bounded, isolated cleanup');
const executable = resolve(process.env.CAPTIVA_WINDOWS_EXE);
const root = resolve(process.env.CAPTIVA_WINDOWS_ROOT);
const upgrade = process.env.CAPTIVA_UPGRADE_INSTALLER;
const output = resolve('out/webview2', upgrade ? 'upgrade' : '.');
const files = join(root, 'Files with spaces');
await Promise.all([mkdir(files, { recursive: true }), mkdir(output, { recursive: true }),
  mkdir(join(root, 'roaming'), { recursive: true }), mkdir(join(root, 'local'), { recursive: true })]);
const runFile = promisify(execFile);
const server = createServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const endpoint = `http://127.0.0.1:${port}`;
const environment = {
  ...process.env,
  APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
  WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`,
  CAPTIVA_CDP_ENDPOINT: endpoint, CAPTIVA_WINDOWS_OUTPUT: output,
};
const evidence = { executable, checks: [], files: [] };
let app;
let browser;
let page;
const errors = [];

async function poll(read, description, timeout = 20_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw new Error(`Timed out: ${description}`);
}

function checked(description) {
  evidence.checks.push(description);
  console.log(`PASS: ${description}`);
}

async function stop() {
  if (app && app.exitCode === null && app.signalCode === null) {
    await runFile('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { timeout: 15_000, windowsHide: true });
    await poll(() => app.exitCode !== null || app.signalCode !== null, 'installed process termination', 10_000);
  }
  app = undefined;
  if (browser) await browser.close();
  browser = undefined;
}

async function start({ recovering = false } = {}) {
  app = spawn(executable, [], { env: environment, windowsHide: false, stdio: 'ignore' });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  await writeFile(join(root, 'app-pid.txt'), String(app.pid));
  await poll(async () => {
    assert.equal(app.exitCode, null, `Captiva exited during startup: ${app.exitCode}`);
    try { return (await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) })).ok; }
    catch { return false; }
  }, 'WebView2 debugging endpoint', 30_000);
  browser = await chromium.connectOverCDP(endpoint, { noDefaults: true, timeout: 20_000 });
  const [context] = browser.contexts();
  assert(context, 'Installed app has no WebView2 context');
  page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 20_000 });
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  if (!recovering) await page.getByRole('combobox', { name: 'Master', exact: true }).waitFor();
}

async function command(label) {
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command…').fill(label);
  const item = page.locator(`[data-slot="command-item"][data-value$=${JSON.stringify(` ${label}`)}]:not([data-disabled="true"])`);
  await item.click();
  await page.getByPlaceholder('Type a command…').waitFor({ state: 'hidden' });
}

async function nativeFile(mode, file, action) {
  const controller = new AbortController();
  const dialog = runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    fileURLToPath(new URL('./windows-file-dialog.ps1', import.meta.url)),
    '-AppProcessId', String(app.pid), '-FilePath', file, '-Mode', mode],
  { timeout: 30_000, windowsHide: true, signal: controller.signal });
  try {
    await Promise.all([dialog, action()]);
    // Closing the picker only starts the read. The old tab can still show
    // editable layers until the opened document replaces it.
    if (mode === 'Open' && file.endsWith('.label')) {
      await page.getByRole('tab', { selected: true, name: basename(file, '.label'), exact: true }).waitFor();
    }
  } finally {
    controller.abort();
    await dialog.catch(() => {});
  }
}

async function field(id) {
  await page.locator(`[data-layer-id=${JSON.stringify(id)}]:visible [data-slot="sidebar-menu-button"]`).click();
  const selector = `[id=${JSON.stringify(`${id}-content`)}]`;
  const content = page.locator(`${selector}:visible`);
  if (await content.getAttribute('data-slot') !== 'button') return content;
  const label = await content.getAttribute('aria-label');
  await content.click();
  return page.getByRole('textbox', { name: label, exact: true })
    .or(page.locator(`${selector}:is(input,[contenteditable=true]):visible`));
}

async function fill(id, value) {
  const control = await field(id);
  await control.fill(value);
  await control.press('Escape');
  await page.getByRole('combobox', { name: 'Master', exact: true }).focus();
}

async function expectValue(id, value) {
  const control = await field(id);
  await poll(async () => (await control.getAttribute('contenteditable') === 'true'
    ? await control.innerText() : await control.inputValue()) === value, `${id} restored to ${value}`);
  await control.press('Escape');
}

async function savedTab() {
  await poll(async () => !(await page.getByRole('tab', { selected: true }).getAttribute('aria-label'))?.includes('(unsaved changes)'), 'saved tab');
}

async function inspect(file, kind, predicate) {
  const result = await poll(async () => {
    const bytes = await readFile(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!bytes) return null;
    const document = archiveDocument(bytes, kind);
    return predicate(document) ? { document, bytes } : null;
  }, `${kind} bytes on disk: ${file}`);
  await copyFile(file, join(output, file.split(/[\\/]/).pop()));
  evidence.files.push({ name: file.split(/[\\/]/).pop(), sha256: createHash('sha256').update(result.bytes).digest('hex') });
  return result.document;
}

function snapshotDocument(record) {
  const bytes = Uint8Array.from(record.bytes);
  return record.splitArt ? JSON.parse(new TextDecoder().decode(bytes)) : archiveDocument(bytes, 'label');
}

// Read committed recovery data only. Never seed storage or call application IPC.
async function committedRecovery() {
  return page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(db => db.name === 'labellab')) return [];
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('labellab');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('recovery', 'readonly');
        const records = tx.objectStore('recovery').getAll();
        tx.oncomplete = () => {
          db.close();
          resolve(records.result.filter(record => record?.bytes).map(record => ({
            bytes: Array.from(record.bytes), splitArt: !!record.splitArt, filePath: record.filePath,
          })));
        };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  });
}

async function exerciseUpgrade(installer) {
  const label = join(files, 'Café before upgrade.label');
  const oldBinary = await readFile(executable);
  await start();
  await command('Dark');
  await page.locator('html[data-theme="dark"]').waitFor();
  await fill('name', 'BEFORE UPGRADE');
  await nativeFile('Save', label, () => command('Save Label'));
  await savedTab();
  await inspect(label, 'label', doc => valueText(doc.values.name) === 'BEFORE UPGRADE');
  const original = await readFile(label);
  await command('Close Tab');
  await stop();
  checked('Installed 0.1.132 wrote a Unicode label and saved Dark appearance');

  // Keep both the actual install location and the isolated WebView2 profile.
  // NSIS consumes /D as its final argument, unquoted even for paths with spaces.
  await runFile(installer, ['/S', `/D=${dirname(executable)}`],
    { timeout: 120_000, windowsHide: true, windowsVerbatimArguments: true });
  const installed = await readFile(executable);
  assert(!oldBinary.equals(installed), 'Upgrade did not replace the old executable');
  assert(installed.equals(await readFile('src-tauri/target/release/label-lab.exe')), 'Wrong upgrade candidate');
  evidence.upgrade = { before: createHash('sha256').update(oldBinary).digest('hex'),
    after: createHash('sha256').update(installed).digest('hex') };
  await start();
  await page.locator('html[data-theme="dark"]').waitFor();
  await nativeFile('Open', label, () => command('Open Label…'));
  await expectValue('name', 'BEFORE UPGRADE');
  assert(original.equals(await readFile(label)), 'Upgrade or Open rewrote the original');
  await fill('name', 'AFTER UPGRADE');
  await command('Save Label');
  await savedTab();
  await inspect(label, 'label', doc => valueText(doc.values.name) === 'AFTER UPGRADE');
  await command('Close Tab');
  await nativeFile('Open', label, () => command('Open Label…'));
  await expectValue('name', 'AFTER UPGRADE');
  await page.screenshot({ path: join(output, 'upgraded.png') });
  checked('Upgraded in place, retained appearance, opened unchanged original and saved/reopened an edit');
}

async function exerciseCleanInstall() {
  await start();
  // Preserve the GPU/preview regression gate in the same installed run.
  await runFile(process.execPath, [fileURLToPath(new URL('./check-windows-preview.mjs', import.meta.url))],
    { env: environment, timeout: 100_000, windowsHide: true, maxBuffer: 1024 * 1024 }).then(result => console.log(result.stdout));
  checked('Rendered, can, four-pack, Mask return and WebGL2 previews');
  await page.getByLabel('View mode', { exact: true }).getByRole('button', { name: 'Rendered', exact: true }).click();

  const label = join(files, 'Windows café label.label');
  const master = join(files, 'Windows shared master.master');
  const pdf = join(files, 'Recovered print.pdf');
  await fill('name', 'WINDOWS FIRST SAVE');
  await fill('abv', '6.4');
  await nativeFile('Save', label, () => command('Save Label'));
  await savedTab();
  await inspect(label, 'label', document => valueText(document.values.name) === 'WINDOWS FIRST SAVE');
  await fill('name', 'WINDOWS SAVED EDIT');
  await command('Save Label');
  await savedTab();
  await inspect(label, 'label', document => valueText(document.values.name) === 'WINDOWS SAVED EDIT' && valueText(document.values.abv) === '6.4');
  checked('Native Save Label, Unicode/space path and in-place overwrite');
  await command('Close Tab');
  await nativeFile('Open', label, () => command('Open Label…'));
  await expectValue('name', 'WINDOWS SAVED EDIT');
  await expectValue('abv', '6.4');
  checked('Native Open Label reopens saved edits');

  await command('Save Master As…');
  let review = page.getByRole('dialog', { name: 'Save Master As', exact: true });
  await review.getByRole('checkbox', { name: 'Select all label changes', exact: true }).click();
  await nativeFile('Save', master, () => review.getByRole('button', { name: 'Save Master As', exact: true }).click());
  await review.waitFor({ state: 'hidden' });
  const originalMaster = await inspect(master, 'master', document => document.layers.some(layer => layer.id === 'name' && valueText(layer.lines) === 'WINDOWS SAVED EDIT'));
  assert.notEqual(originalMaster.id, 'starter', 'Save Master As must fork the built-in master');
  assert.equal(originalMaster.name, 'Windows shared master');
  await fill('name', 'WINDOWS MASTER UPDATE');
  await command('Save Master…');
  review = page.getByRole('dialog', { name: 'Save Master', exact: true });
  await review.getByRole('checkbox').click();
  await review.getByRole('button', { name: 'Save Master', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
  const updatedMaster = await inspect(master, 'master', document => document.layers.some(layer => layer.id === 'name' && valueText(layer.lines) === 'WINDOWS MASTER UPDATE'));
  assert.equal(updatedMaster.id, originalMaster.id, 'Save Master must preserve identity');
  await command('Save Label');
  await savedTab();
  await inspect(label, 'label', document => document.masterId === updatedMaster.id);
  await command('Close Tab');
  await nativeFile('Open', master, () => command('Open Master…'));
  await page.getByRole('combobox', { name: 'Master', exact: true }).filter({ hasText: updatedMaster.name }).waitFor();
  await expectValue('name', 'WINDOWS MASTER UPDATE');
  // Persist this separate master-open tab before closing it, so it cannot
  // leave an unrelated draft in the crash-recovery case.
  await nativeFile('Save', join(files, 'Master reopened.label'), () => command('Save Label'));
  await savedTab();
  await command('Close Tab');
  await nativeFile('Open', label, () => command('Open Label…'));
  await expectValue('name', 'WINDOWS MASTER UPDATE');
  checked('Save Master As forks, Save Master overwrites, native master and linked label reopen');

  await fill('name', 'WINDOWS UNSAVED RECOVERY');
  await fill('abv', '7.3');
  await poll(async () => (await committedRecovery()).some(record => {
    const document = snapshotDocument(record);
    return record.filePath === label && valueText(document.values.name) === 'WINDOWS UNSAVED RECOVERY' && valueText(document.values.abv) === '7.3';
  }), 'committed unsaved recovery snapshot');
  const beforeCrash = await readFile(label);
  await command('New Tab');
  await fill('name', 'WINDOWS UNTITLED RECOVERY');
  const untitledName = 'WINDOWS UNTITLED RECOVERY (unsaved changes)';
  await page.getByRole('tab', { selected: true, name: untitledName, exact: true }).waitFor();
  await poll(async () => (await committedRecovery()).some(record => {
    const document = snapshotDocument(record);
    return !record.filePath && valueText(document.values.name) === 'WINDOWS UNTITLED RECOVERY';
  }), 'committed untitled recovery snapshot');
  await page.screenshot({ path: join(output, 'before-crash.png') });
  // Force-kill the native process tree: no beforeunload, orderly quit or save.
  await stop();
  await start({ recovering: true });
  const recovery = page.getByRole('dialog', { name: 'Restore unsaved changes?', exact: true });
  await recovery.getByRole('button', { name: /^Restore(?: All)?$/ }).click();
  await recovery.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: untitledName, exact: true }).click();
  await expectValue('name', 'WINDOWS UNTITLED RECOVERY');
  const untitledFile = join(files, 'Recovered untitled.label');
  await nativeFile('Save', untitledFile, () => command('Save Label'));
  await savedTab();
  await inspect(untitledFile, 'label', document => valueText(document.values.name) === 'WINDOWS UNTITLED RECOVERY');
  await command('Close Tab');
  await page.locator(`[role="tab"][title=${JSON.stringify(label)}]`).click();
  await expectValue('name', 'WINDOWS UNSAVED RECOVERY');
  await expectValue('abv', '7.3');
  assert.deepEqual(await readFile(label), beforeCrash, 'Crash/relaunch must not save unsaved content');
  await page.screenshot({ path: join(output, 'after-recovery.png') });
  checked('Forced native crash, isolated-profile relaunch, bound and untitled recovery, unchanged original file');
  await command('Save Label');
  await savedTab();
  await inspect(label, 'label', document => valueText(document.values.name) === 'WINDOWS UNSAVED RECOVERY' && valueText(document.values.abv) === '7.3');
  await command('Close Tab');
  await nativeFile('Open', label, () => command('Open Label…'));
  await expectValue('name', 'WINDOWS UNSAVED RECOVERY');
  checked('Recovered document retains native Save binding and reopens from disk');

  await nativeFile('Save', pdf, () => command('Export PDF'));
  await page.getByText('Saved Recovered print.pdf', { exact: true }).waitFor();
  const bytes = await readFile(pdf);
  evidence.pdf = await verifyExport(bytes, ['WINDOWS UNSAVED RECOVERY', '7.3% alc by vol']);
  await copyFile(pdf, join(output, 'Recovered print.pdf'));
  evidence.files.push({ name: 'Recovered print.pdf', sha256: createHash('sha256').update(bytes).digest('hex') });
  checked('Native PDF export: recovered glyphs, ABV, trim/bleed, White Ink Separation and overprint');
}

try {
  if (upgrade) await exerciseUpgrade(upgrade);
  else await exerciseCleanInstall();
  assert.deepEqual(errors, [], 'Installed WebView2 reported errors');
  evidence.ok = true;
} catch (error) {
  evidence.ok = false;
  evidence.error = error.stack ?? String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'journey-failure.png'), timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  evidence.webviewErrors = errors;
  try {
    await stop();
  } catch (error) {
    evidence.ok = false;
    evidence.cleanupError = error.stack ?? String(error);
    throw error;
  } finally {
    await writeFile(join(output, 'installed-journey.json'), JSON.stringify(evidence, null, 2));
  }
}
