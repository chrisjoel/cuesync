// Real-browser end-to-end check of the offline-first promise. Needs `pnpm dev:stack` and the web app (`pnpm --filter @cuesync/web dev`).
// Run:  node scripts/e2e-browser.mjs     (requires Playwright to be importable; see docs/08-run-the-mvp.md)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');

const WEB = process.env.WEB ?? 'http://localhost:5173';
const browser = await chromium.launch();
const ctx = await browser.newContext({
  geolocation: { latitude: 3.87, longitude: 11.52 },
  permissions: ['geolocation'],
});
const page = await ctx.newPage();
page.on('websocket', (w) => {
  console.log('ws open', w.url().replace(/token=[^&]+/, 'token=***'));
  w.on('framereceived', (f) => console.log('ws frame', String(f.payload).slice(0, 160)));
  w.on('close', () => console.log('ws close'));
});
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let n = 0;
const ok = (m) => console.log(`ok ${++n} - ${m}`);

const user = `pw${Date.now().toString(36)}`;
await page.goto(WEB);
await page.getByRole('button', { name: 'Create account' }).click();
await page.locator('input[name=username]').fill(user);
await page.locator('input[name=password]').fill('pw-12345678');
await page.locator('input[name=displayName]').fill('Browser Joel');
await page.locator('form button[type=submit]').click();
await page.getByText('Venues near you').waitFor();
ok('register and land on the venue list');

await page.getByRole('button', { name: 'Buy ticket' }).first().click();
await page.getByText('left').first().waitFor();
ok('bought a ticket');

// --- the offline promise ---
await ctx.setOffline(true);
await page
  .getByRole('button', { name: /Check in/ })
  .first()
  .click();
await page.getByText(/waiting to sync/).waitFor();
ok('offline: check-in is accepted locally and shown as waiting to sync');

await ctx.setOffline(false);
await page.waitForFunction(
  () =>
    new Promise((res) => {
      const r = indexedDB.open('cuesync');
      r.onsuccess = () => {
        const g = r.result.transaction('outbox').objectStore('outbox').count();
        g.onsuccess = () => res(g.result === 0);
      };
    }),
  null,
  { timeout: 30000, polling: 500 },
);
await page.getByText('All changes synced').waitFor({ timeout: 5000 });
ok('back online: the outbox drained');

console.log(
  'outbox:',
  JSON.stringify(
    await page.evaluate(
      () =>
        new Promise((res) => {
          const r = indexedDB.open('cuesync');
          r.onsuccess = () => {
            const g = r.result.transaction('outbox').objectStore('outbox').getAll();
            g.onsuccess = () => res(g.result);
          };
        }),
    ),
  ),
);
// The dev Durable Object keeps state between runs, so the venue may already be full: both outcomes prove the live queue works.
await page.locator('.banner, section .big').first().waitFor({ timeout: 15000 });
const queueText = await page.locator('section[aria-labelledby=q-title]').innerText();
assert.match(queueText, /#\d+|Your table is ready|T\d/);
ok(`live queue pushed my status to the phone (${queueText.replace(/\s+/g, ' ').slice(0, 60)})`);

// --- leaderboard ---
await page.getByRole('tab', { name: 'Leaderboard' }).click();
await page.locator('input[type=number]').fill('77');
await page.getByRole('button', { name: 'Submit score' }).last().click();
await page
  .locator('ol.board li.me')
  .first()
  .waitFor({ timeout: 15000 })
  .catch(async (e) => {
    console.log(
      'OUTBOX:',
      JSON.stringify(
        await page.evaluate(
          () =>
            new Promise((res) => {
              const r = indexedDB.open('cuesync');
              r.onsuccess = () => {
                const g = r.result.transaction('outbox').objectStore('outbox').getAll();
                g.onsuccess = () => res(g.result);
              };
            }),
        ),
      ),
    );
    console.log('PAGE:', (await page.locator('main').innerText()).slice(0, 700));
    throw e;
  });
assert.ok((await page.locator('ol.board li.me').first().innerText()).includes('77'));
ok('score submitted via outbox and visible on the leaderboard');

assert.deepEqual(errors, []);
await browser.close();
console.log(`\nall ${n} browser checks passed`);
