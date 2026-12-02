// Drives the staff screen in a real browser: a player (created through the API) is in the queue; staff start and finish the session;
// the ticket must be charged exactly once. Needs `pnpm dev:stack` and `pnpm --filter @cuesync/venue-screen dev`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH ?? 'playwright');
const GW = 'http://127.0.0.1:8787',
  AUTH = 'http://127.0.0.1:8788',
  SCREEN = process.env.SCREEN ?? 'http://localhost:5174';
const j = async (u, init = {}, tok) => {
  const r = await fetch(u, {
    ...init,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const VENUE = 'v-omnisports';
let n = 0;
const ok = (m) => console.log(`ok ${++n} - ${m}`);

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${SCREEN}/?venue=${VENUE}`);
await page.locator('input[name=u]').fill('staff');
await page.locator('input[name=p]').fill('staff-pass-123');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.getByText('live', { exact: true }).waitFor({ timeout: 15000 });
ok('staff signs in; screen connects live over WebSocket');

// free the venue from leftovers of earlier runs
for (let i = 0; i < 20; i++) {
  const b = page.getByRole('button', { name: /^(Finish|No-show)$/ }).first();
  if (!(await b.count())) break;
  await b.click();
  await page.waitForTimeout(300);
}

const name = `scr${Date.now().toString(36)}`;
const reg = await j(`${AUTH}/register`, {
  method: 'POST',
  body: JSON.stringify({ username: name, password: 'pw-12345678', displayName: 'Screen Player' }),
});
const tok = reg.body.token;
const tk = await j(
  `${GW}/v1/tickets`,
  { method: 'POST', body: JSON.stringify({ venueId: VENUE, kind: 'time', amount: 30 }) },
  tok,
);
const sync = await j(
  `${GW}/v1/sync/batch`,
  {
    method: 'POST',
    body: JSON.stringify({
      items: [
        {
          id: randomUUID(),
          type: 'queue.checkin',
          clientTs: Date.now(),
          payload: { venueId: VENUE, ticketId: tk.body.id },
        },
      ],
    }),
  },
  tok,
);
assert.equal(sync.body.results[0].status, 'applied', JSON.stringify(sync.body));
await page.locator('strong', { hasText: 'Screen Player' }).waitFor({ timeout: 10000 });
ok('a player checking in appears on the staff screen in real time');

await page.getByRole('button', { name: 'Start' }).first().click();
await page
  .getByText(/playing/)
  .first()
  .waitFor({ timeout: 10000 });
ok('staff Start -> player is playing');
await page.getByRole('button', { name: 'Finish' }).first().click();
await page.locator('strong', { hasText: 'Screen Player' }).waitFor({ state: 'detached', timeout: 10000 });
ok('staff Finish -> player leaves the board');

let used = 0;
for (let i = 0; i < 20 && used === 0; i++) {
  // the charge is delivered asynchronously (outbox in the Durable Object)
  const list = await j(`${GW}/v1/tickets`, {}, tok);
  used = list.body.tickets[0].consumed;
  if (!used) await new Promise((r) => setTimeout(r, 500));
}
assert.ok(used >= 1 && used <= 2, `consumed=${used}`);
ok(`ticket charged once for the time played (${used} min)`);

await page.goto(`${SCREEN}/?venue=${VENUE}&mode=tv`);
await page.getByText('live', { exact: true }).waitFor({ timeout: 15000 });
assert.equal(await page.getByRole('button', { name: /Start|Finish|No-show|Sign out/ }).count(), 0);
ok('TV mode shows the board with no controls');
assert.deepEqual(errors, []);
await browser.close();
console.log(`\nall ${n} venue-screen checks passed`);
