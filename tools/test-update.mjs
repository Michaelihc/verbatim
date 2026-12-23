// Browser checks that installed copies update as a whole. Install Playwright and Chromium first, then run:
// node tools/test-update.mjs [path/to/playwright/index.mjs]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, extname } from 'node:path';

const { chromium } = await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : 'playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const PACK = '/packs/9702-definitions.json';

// Serves the site as release `name`: its code, one of its packs and its worker all carry the name.
let release = { name: 'one', missing: null };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.replace(/\/$/, '/index.html');
  try {
    if (path === release.missing) throw new Error('missing');
    let body = await readFile(resolve(root, `.${path}`));
    if (path === '/sw.js') body = String(body).replace(/^const VERSION = .*$/m, `const VERSION = '${release.name}';`);
    if (path === '/js/main.js') body = `${body}\nwindow.release = '${release.name}';`;
    if (path === PACK) body = JSON.stringify({ ...JSON.parse(body), title: release.name });
    const types = { '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.html': 'text/html' };
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'max-age=600'); // as on GitHub Pages
    res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true });
try {
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const running = async () => {
    await page.waitForSelector('.shelf-tools');
    return page.evaluate(async pack => ({ code: window.release, pack: (await (await fetch(pack)).json()).title }), PACK);
  };
  const caches = () => page.evaluate(() => window.caches.keys());
  const progress = () => page.evaluate(() => localStorage.getItem('verbatim:v1'));
  const prompt = page.locator('.toast.update button');
  // Ask for an update and wait until the new worker has installed or been thrown away.
  const settle = () => page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg.update().catch(() => {});
    const w = reg.installing;
    if (w) await new Promise(r => w.addEventListener('statechange', r));
    return reg.waiting ? 'waiting' : 'none';
  });

  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.evaluate(async () => {
    window.caches.open('verbatim-packs'); // left behind by older versions
    const { state, save } = await import('/js/store.js');
    state.xp = 321;
    save();
  });
  const saved = await progress();
  await page.reload();
  assert.deepEqual(await running(), { code: 'one', pack: 'one' });

  // An update that can't download in full is dropped, and the current version stays whole.
  release = { name: 'broken', missing: PACK };
  await page.reload();
  await page.waitForSelector('.shelf-tools');
  assert.equal(await settle(), 'none');
  await page.reload();
  assert.deepEqual(await running(), { code: 'one', pack: 'one' });
  assert.equal(await prompt.count(), 0);

  // A good update is offered, and changes nothing until it is accepted.
  release = { name: 'two', missing: null };
  await page.reload();
  await page.waitForSelector('.shelf-tools');
  assert.equal(await settle(), 'waiting');
  for (let i = 0; i < 2; i++) {
    await page.reload();
    assert.deepEqual(await running(), { code: 'one', pack: 'one' });
    await prompt.waitFor();
  }

  // Accepting it switches code and packs together, keeps progress and clears old caches.
  await Promise.all([page.waitForEvent('load'), prompt.click()]);
  assert.deepEqual(await running(), { code: 'two', pack: 'two' });
  assert.equal(await progress(), saved);
  assert.deepEqual(await caches(), ['verbatim-two']);

  // The new version works with no server at all.
  await new Promise(r => { server.close(r); server.closeAllConnections(); });
  await page.reload();
  assert.deepEqual(await running(), { code: 'two', pack: 'two' });
  assert.equal(await prompt.count(), 0);
  assert.deepEqual(errors, []);
  console.log('Update checks passed: failed download, prompt, no mixed versions, progress, old caches and offline.');
} finally {
  await browser.close();
  server.close();
}
