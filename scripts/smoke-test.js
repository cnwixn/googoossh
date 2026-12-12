'use strict';

/**
 * Browser smoke test for the local demo mode.
 * Requires Chrome or Edge plus playwright-core (dev dependency).
 *
 *   npm run demo            # in one terminal
 *   npm run smoke           # in another
 *
 * Set CHROME_PATH to override the browser, or HEADED=1 to watch the test.
 * Screenshots are written to docs/screenshot.png and docs/screenshot-x11.png.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';

const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
].filter(Boolean);

const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) {
  console.error('No Chrome/Edge binary found. Set CHROME_PATH.');
  process.exit(2);
}

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: process.env.HEADED !== '1',
    args: [
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });

  context.on('page', (page) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        console.log(`[console:${msg.type()}] ${msg.text()}`);
      }
    });
    page.on('pageerror', (err) => console.log(`[pageerror] ${err.message}`));
  });

  if (process.env.NO_WEBGPU === '1') {
    await context.addInitScript(() => {
      try {
        Object.defineProperty(Navigator.prototype, 'gpu', {
          configurable: true,
          get: () => undefined,
        });
      } catch {
        /* ignore */
      }
    });
  }

  const page = await context.newPage();
  const mainDisplaySockets = [];
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname === '/ws/display') mainDisplaySockets.push(ws.url());
  });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.locator('header').count(), 1);
  assert.equal(await page.locator('#display-canvas, #display-video').count(), 0);
  const config = await (await page.request.get(BASE_URL + '/api/config')).json();
  if (config.nativeWindows) {
    const gui = page.locator('select[name=gui]');
    const client = page.locator('select[name=client]');
    await gui.waitFor();
    assert.equal(await gui.inputValue(), 'native');
    assert.equal(await client.inputValue(), 'openssh');
    assert.equal(await page.locator('input[name=password]').isVisible(), false);
    await client.selectOption('plink');
    assert.equal(await page.locator('input[name=password]').isVisible(), true);
    await gui.selectOption('web');
    await page.locator('#new-session').click();
    assert.equal(await page.locator('.session-panel:visible select[name=gui]').inputValue(), 'native');
    // Compare equal-width rows in the actual renderer, without contacting an SSH host.
    const rows = ['abcd', '中文', '中，', '（字', '字。', 'a中b'];
    await page.routeWebSocket('**/ws/terminal', (socket) => {
      socket.onMessage((message) => {
        if (JSON.parse(message).type !== 'start') return;
        const data = rows.map((text) => text.repeat(12) + '\x1b[31m|\x1b[0m').join('\r\n');
        socket.send(JSON.stringify({ type: 'data', data }));
      });
    });
    const panel = page.locator('.session-panel:visible');
    await panel.locator('input[name=host]').fill('example.org');
    await panel.locator('input[name=username]').fill('demo');
    await panel.locator('button[type=submit]').click();
    const markers = panel.locator('.xterm-rows span').filter({ hasText: /^\|$/ });
    await markers.nth(rows.length - 1).waitFor();
    const positions = await markers.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
    assert.ok(Math.max(...positions) - Math.min(...positions) < 2, `CJK column drift: ${positions}`);
    await page.locator('#close-session').click();
    assert.equal(await gui.inputValue(), 'web');
    assert.equal(await client.inputValue(), 'plink');
  }
  if (process.env.SKIP_TERMINAL !== '1') {
    await page.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor();
  }

  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.locator('#popout-display').click(),
  ]);
  await popup.waitForURL('**/display.html');
  await popup.locator('#display-status').filter({ hasText: /^Streaming$/ }).waitFor();
  await popup.waitForFunction(() => document.getElementById('display-video').currentTime > 0);

  const state = await popup.evaluate(() => {
    const text = (id) => document.getElementById(id)?.textContent;
    const canvas = document.getElementById('display-canvas');
    const video = document.getElementById('display-video');
    return {
      title: document.title,
      displayStatus: text('display-status'),
      renderBadge: text('render-badge'),
      renderBadgeHidden: document.getElementById('render-badge')?.hidden,
      hasWebGpu: !!navigator.gpu,
      videoTime: video ? Number(video.currentTime.toFixed(2)) : null,
      videoReadyState: video ? video.readyState : null,
      videoVisible: video ? video.classList.contains('is-visible') : null,
      videoSize: video ? [video.videoWidth, video.videoHeight] : null,
      canvasSize: canvas ? [canvas.width, canvas.height] : null,
      canvasHidden: canvas?.hidden,
    };
  });
  state.termStatus = await page.locator('#term-status').textContent();

  console.log(JSON.stringify(state, null, 2));

  const shotPath = process.env.SHOT_PATH || path.join(__dirname, '..', 'docs', 'screenshot.png');
  const { dir, name, ext } = path.parse(shotPath);
  const popupShotPath = path.join(dir, `${name}-x11${ext}`);
  await popup.screenshot({ path: popupShotPath });
  await page.screenshot({ path: shotPath });
  console.log(`screenshot: ${shotPath}`);
  console.log(`X11 screenshot: ${popupShotPath}`);

  assert.deepEqual(mainDisplaySockets, []);
  assert.equal(state.renderBadgeHidden, false);
  const fallback = process.env.NO_WEBGPU === '1';
  assert.equal(state.renderBadge, fallback ? 'Video fallback' : 'WebGPU');
  assert.equal(state.videoVisible, fallback);
  assert.equal(state.canvasHidden, fallback);
  if (!fallback) assert.deepEqual(state.canvasSize, state.videoSize);

  await browser.close();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
