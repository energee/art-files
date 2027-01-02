// Run against the Windows release executable with its own WebView2 profile.
// Compare within this run: GPU, display scale and font rasterization vary by host.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const endpoint = process.env.CAPTIVA_CDP_ENDPOINT ?? 'http://127.0.0.1:9222';
const output = process.env.CAPTIVA_WINDOWS_OUTPUT ?? 'out/webview2';
const deadline = Date.now() + 30_000;
while (true) {
  try {
    if ((await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) })).ok) break;
  } catch (error) {
    if (Date.now() >= deadline) throw error;
  }
  assert(Date.now() < deadline, 'WebView2 debugging endpoint unavailable');
  await delay(250);
}

// Fraction of pixels with a visible RGB change, ignoring minor antialiasing noise.
function difference(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - b.data[i]) > 12 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 12 ||
        Math.abs(a.data[i + 2] - b.data[i + 2]) > 12) changed++;
  }
  return changed / (a.width * a.height);
}

function hasContent({ data, width, height }) {
  let foreground = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) > 45) foreground++;
  }
  return foreground > width * height * 0.02;
}

async function check(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const view = name => page.getByLabel('View mode', { exact: true }).getByRole('button', { name, exact: true });
  const canvas = page.getByRole('region', { name: /^3D can view/ }).locator('canvas');
  async function capture(name, previous) {
    const end = Date.now() + 20_000;
    let last;
    do {
      const image = PNG.sync.read(await canvas.screenshot({ path: `${output}/${name}.png` }));
      if (last && hasContent(image) && difference(last, image) < 0.001 &&
          (!previous || difference(previous, image) > 0.02)) {
        console.log(`${name}: ${image.width}x${image.height}`);
        return image;
      }
      last = image;
      await delay(150);
    } while (Date.now() < end);
    throw new Error(`${name}: blank, unchanged or unstable preview. ${errors.join('\n')}`);
  }

  await view('Rendered').click();
  const flat = await capture('rendered');
  assert(await canvas.evaluate(el => {
    const gl = el.getContext('webgl2');
    return gl && !gl.isContextLost() && gl.getError() === gl.NO_ERROR;
  }), 'WebGL2 unavailable or in error');
  await view('Can').click();
  const can = await capture('can', flat);
  await page.getByTitle('Four-pack', { exact: true }).click();
  const pack = await capture('pack', can);
  await view('Mask').click();
  await canvas.waitFor({ state: 'hidden' });
  await view('Can').click();
  const returned = await capture('pack-return');
  const drift = difference(pack, returned);
  assert(drift < 0.005, `Four-pack changed after Mask: ${(100 * drift).toFixed(2)}% of pixels`);
  assert.deepEqual(errors, []);
}

const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true, timeout: 20_000 });
try {
  const [context] = browser.contexts();
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 15_000 });
  page.setDefaultTimeout(20_000);
  try {
    await check(page);
  } catch (error) {
    await page.screenshot({ path: `${output}/failure.png`, timeout: 5000 }).catch(() => {});
    throw error;
  }
} finally {
  await browser.close();
}
