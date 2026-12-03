// End-to-end smoke test of the running dev stack (pnpm dev:stack). Exercises the REAL chain:
// phone-like client -> edge gateway (JWT) -> origin -> services, plus the Durable Object live queue.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import process from 'node:process';
import { console } from 'node:console';

function withoutTrailingSlashes(pathname) {
  let end = pathname.length;
  while (end > 0 && pathname[end - 1] === '/') end -= 1;
  return pathname.slice(0, end);
}

function endpointBase(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) base URL`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must not contain credentials, a query, or a fragment`);
  }
  return url.origin + withoutTrailingSlashes(url.pathname);
}

const GW = endpointBase(process.env.GATEWAY ?? 'http://127.0.0.1:8787', 'GATEWAY');
const AUTH = endpointBase(process.env.AUTH ?? 'http://127.0.0.1:8788', 'AUTH');

function formatRequestFailure(target) {
  return 'Smoke-test request failed for ' + target.origin + target.pathname;
}

async function fetchWithoutQueryLeak(url, options) {
  try {
    return await globalThis.fetch(url, options);
  } catch {
    const target = new URL(url);
    throw new Error(formatRequestFailure(target));
  }
}

const j = async (url, init = {}, token) => {
  const res = await fetchWithoutQueryLeak(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
let n = 0;
const step = (name) => {
  n += 1;
  console.log('ok ' + n + ' - ' + name);
};

const name = `smoke${Date.now().toString(36)}`;
const reg = await j(`${AUTH}/register`, {
  method: 'POST',
  body: JSON.stringify({ username: name, password: 'pw-12345678', displayName: 'Smoke' }),
});
assert.equal(reg.status, 201, JSON.stringify(reg.body));
const login = await j(`${AUTH}/login`, {
  method: 'POST',
  body: JSON.stringify({ username: name, password: 'pw-12345678' }),
});
assert.equal(login.status, 200);
const tok = login.body.token ?? login.body.accessToken;
assert.ok(tok);
step('register + login');

assert.equal((await j(`${GW}/v1/tickets`)).status, 401);
step('gateway refuses requests without a token');

const venues = await j(`${GW}/v1/public/venues?lat=3.87&lng=11.52&radiusKm=10`, {}, tok);
assert.equal(venues.status, 200);
assert.ok(venues.body.venues?.length > 0 || venues.body.length > 0);
step('nearby venues');

const buy = await j(
  `${GW}/v1/tickets`,
  { method: 'POST', body: JSON.stringify({ venueId: 'v-bastos', kind: 'time', amount: 30 }) },
  tok,
);
assert.equal(buy.status, 201, JSON.stringify(buy.body));
const ticketId = buy.body.id ?? buy.body.ticket?.id;
step('buy a 30-minute ticket');

const mid = randomUUID();
const batch = {
  items: [
    { id: mid, type: 'queue.checkin', clientTs: Date.now(), payload: { venueId: 'v-bastos', ticketId } },
  ],
};
const s1 = await j(`${GW}/v1/sync/batch`, { method: 'POST', body: JSON.stringify(batch) }, tok);
assert.equal(s1.status, 200, JSON.stringify(s1.body));
assert.equal(s1.body.results[0].status, 'applied', JSON.stringify(s1.body));
const s2 = await j(`${GW}/v1/sync/batch`, { method: 'POST', body: JSON.stringify(batch) }, tok);
assert.equal(s2.body.results[0].status, 'duplicate');
step('offline check-in delivered once; replay is a duplicate');

const sc = {
  items: [
    { id: randomUUID(), type: 'score.submit', clientTs: Date.now(), payload: { game: '8-ball', score: 42 } },
  ],
};
const s3 = await j(`${GW}/v1/sync/batch`, { method: 'POST', body: JSON.stringify(sc) }, tok);
assert.equal(s3.body.results[0].status, 'applied', JSON.stringify(s3.body));
step('score submitted through the outbox path');

const lb = await j(`${GW}/v1/leaderboard?game=8-ball&period=all`, {}, tok);
assert.equal(lb.status, 200);
assert.ok(JSON.stringify(lb.body).includes('42'));
const me = await j(`${GW}/v1/leaderboard/me?game=8-ball&period=all`, {}, tok);
assert.equal(me.status, 200);
step('leaderboard + my rank');

const day = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const range = `from=${day(7)}&to=${day(-1)}`;
const staff = await j(`${AUTH}/login`, {
  method: 'POST',
  body: JSON.stringify({ username: 'staff', password: 'staff-pass-123' }),
});
const stok = staff.body.token ?? staff.body.accessToken;
const rep = await j(`${GW}/v1/reports/top-players?game=8-ball&${range}`, {}, stok);
assert.equal(rep.status, 200, JSON.stringify(rep.body));
assert.equal((await j(`${GW}/v1/reports/top-players?game=8-ball&${range}`, {}, tok)).status, 403);
step('top-players report: staff yes, player forbidden');

console.log('\nall ' + n + ' checks passed');
