// Browser checks for the Most asked mode. Install Playwright and Chromium first, then run:
// node tools/test-most-asked.mjs [path/to/playwright/index.mjs]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, extname } from 'node:path';

const { chromium } = await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : 'playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const cite = (n, year) => Array.from({ length: n }, (_, i) => ({ paper: '9702/42', session: `May/June ${year}`, question: `${i + 1}(a)` }));
const item = (id, sources, extra) => ({ id, term: id, prompt: 'Define it.', answer: `The answer for ${id}.`, sources, ...extra });
// A small pack, so a whole lap can be typed: ranked by recent papers, then by all papers.
const pack = {
  id: '9702-definitions', title: 'Physics definitions', subject: 'Physics', syllabus: '9702', kind: 'definition',
  units: [
    { id: 'as-unit', title: 'AS unit', level: 'AS', items: [item('as-top', cite(5, 2024)), item('as-low', cite(1, 2016))] },
    { id: 'a2-one', title: 'A2 one', level: 'A2', items: [
      item('old-favourite', cite(6, 2016)), item('second', cite(2, 2023)),
      item('syllabus-only', [{ paper: '9702 syllabus', session: '2025-2027', section: 'Topic 15' }])] },
    { id: 'a2-two', title: 'A2 two', level: 'A2', items: [item('first', cite(3, 2025)), item('second-with-older', [...cite(2, 2022), ...cite(1, 2015)])] },
  ],
};
const A2 = ['first', 'second-with-older', 'second', 'old-favourite'];

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const types = { '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.html': 'text/html' };
    const file = resolve(root, `.${path === '/' ? '/index.html' : path}`);
    res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    res.end(path === '/packs/9702-definitions.json' ? JSON.stringify(pack) : await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const term = () => page.locator('.card-term').textContent();
  const order = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('verbatim:play-session:v1')).order.map(k => k.split('/')[1]));
  const complete = async wrong => {
    const text = (await page.locator('#answer .ch').allTextContents()).join('');
    await page.locator('.type-input').fill(wrong ? text.replace(/[a-z]/g, 'z') : text);
    await page.waitForSelector('.result');
  };
  const home = async () => { await page.goto(`${origin}/#/`); await page.waitForSelector('.shelf-tools'); };
  await page.goto(origin);
  await page.waitForSelector('.shelf-tools');
  await page.evaluate(async () => {
    const { state, save } = await import('/js/store.js');
    Object.assign(state.settings, { autoAdvance: false, sound: false, warmup: false, drills: false });
    save();
  });

  // Offered where answers have come up repeatedly, and not for equations or pseudocode.
  const offered = {};
  for (const subject of await page.locator('[data-subject]').evaluateAll(b => b.map(x => x.dataset.subject))) {
    await page.locator(`[data-subject="${subject}"]`).click();
    for (const id of await page.locator('[data-pack]').evaluateAll(b => b.map(x => x.dataset.pack))) {
      await page.locator(`[data-pack="${id}"]`).click();
      offered[id] = await page.locator('#most-asked').count();
    }
  }
  assert.deepEqual(offered, { '9702-definitions': 1, '9702-equations': 0, '9618-definitions': 1, '9618-pseudocode': 0 });

  // The level filter carries over, and the order goes by recent papers, then all papers.
  await page.locator('[data-subject="Physics"]').click();
  await page.locator('[data-pack="9702-definitions"]').click();
  await page.locator('[data-level="A2"]').click();
  await page.locator('#most-asked').click();
  await page.waitForSelector('.card-term');
  assert.deepEqual(await order(), A2);
  assert.equal(await page.locator('.tag.asked').textContent(), '3 papers since 2022');
  await complete();
  await page.locator('#next').click();
  assert.equal(await term(), 'second-with-older');

  // A reload keeps the lap; Continue brings the mode back; a new session carries on down the list.
  await page.reload(); await page.waitForSelector('.card-term');
  assert.equal(await term(), 'second-with-older');
  await home();
  assert.match(await page.locator('#continue').textContent(), /Most asked A2 definitions/);
  await page.evaluate(() => sessionStorage.clear());
  await page.locator('#continue').click();
  await page.waitForSelector('.card-term');
  assert.deepEqual(await order(), [...A2.slice(1), 'first']);

  // The next lap starts with slips, then goes back to the most asked.
  for (let i = 0; i < A2.length; i++) { await complete((await term()) === 'second'); await page.locator('#next').click(); }
  await page.waitForSelector('.lap-card');
  await page.locator('#again').click();
  await page.waitForSelector('.card-term');
  assert.deepEqual(await order(), ['second', 'first', 'second-with-older', 'old-favourite']);

  // Without a level, AS and A2 are ranked together. Random still covers every answer.
  await page.goto(`${origin}/#/play?pack=9702-definitions&unit=*&mode=train&by=asked`);
  await page.waitForFunction(() => document.querySelector('.play-where b')?.textContent === 'Most asked definitions');
  assert.equal((await order()).length, 6);
  await page.goto(`${origin}/#/play?pack=9702-definitions&unit=*&mode=train&level=A2`);
  await page.waitForFunction(() => document.querySelector('.play-where b')?.textContent === 'Random A2 definitions');
  assert.equal((await order()).length, 5);
  assert.equal(await page.locator('.tag.asked').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Most asked checks passed: where offered, ranking, level, reload, continue, carry on, next lap and random.');
} finally {
  await browser.close();
  server.close();
}
