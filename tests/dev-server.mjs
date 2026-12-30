// Opens the app through the Vite development server. The API is a server with its own empty data, never the app on port 4780.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { findBrowser, startServer } from '../test/ui/harness.mjs';

const api = await startServer({ accounts: false });
let vite, browser;
try {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0, proxy: { '/api': api.base } }, logLevel: 'warn' });
  assert.equal(vite.config.server.proxy['/api'], api.base);
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const made = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'bm' },
    body: JSON.stringify({ name: 'Through Vite', key: 'VIT' }),
  });
  assert.equal(made.status, 201);
  browser = await chromium.launch({ executablePath: findBrowser() });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.getByText('Through Vite').first().waitFor({ timeout: 30000 });
  assert(await page.evaluate(() => !!document.querySelector('script[src*="@vite/client"]')), 'served by Vite');
  assert.deepEqual(errors, []);
  console.log('ok: the development server shows the app and passes API calls on');
} finally {
  await browser?.close();
  await vite?.close();
  await api.stop();
}
