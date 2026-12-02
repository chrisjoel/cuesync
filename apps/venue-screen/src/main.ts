import './styles.css';
import {
  authRequest,
  connectLive,
  loadSession,
  saveSession,
  type LiveStatus,
  type Session,
} from '@cuesync/client-kit';
import { DEMO_VENUES } from '@cuesync/contracts';
import { el, fill } from './dom';

/**
 * Staff floor. The designed board works with no backend (demo).
 * Sign in to drive the live queue socket for this venue instead.
 */
type Playing = { kind: 'playing'; a: string; b: string; sa: number; sb: number; frame: number };
type Held = { kind: 'held'; a: string; b: string; left: number };
type Practice = { kind: 'practice'; name: string; played: number; total: number };
type Free = { kind: 'free' };
type Table = { id: number; state: Playing | Held | Practice | Free };
type Pair = { a: string; b: string; race: string; eta: string };
type Solo = { name: string; wait: number };

const app = document.getElementById('app')!;
const params = new URLSearchParams(location.search);
const tv = params.get('mode') === 'tv';
if (tv) document.body.classList.add('tv');
const venueId = params.get('venue') ?? DEMO_VENUES[0]!.id;
const venueName = params.get('venue')
  ? (DEMO_VENUES.find((v) => v.id === venueId)?.name ?? venueId)
  : 'Bastos Break Room';

let session: Session | null = loadSession();
let authOpen = false;
let authError = '';
let liveStatus: LiveStatus = 'offline';
let live: ReturnType<typeof connectLive> | null = null;

let tables: Table[] = [
  { id: 1, state: { kind: 'playing', a: 'Mbarga T.', b: 'Eric N.', sa: 3, sb: 2, frame: 6 } },
  { id: 2, state: { kind: 'held', a: 'Jo E.', b: 'Ngono P.', left: 161 } },
  { id: 3, state: { kind: 'practice', name: 'Sandrine K.', played: 2, total: 3 } },
  { id: 4, state: { kind: 'free' } },
];
const pair: Pair | null = {
  a: 'Aïcha B.',
  b: 'Paul O.',
  race: 'Race to 3',
  eta: 'next free table in about 22 min',
};
const looking: Solo[] = [
  { name: 'Fabrice M.', wait: 4 },
  { name: 'Nadine T.', wait: 1 },
];

function send(cmd: Record<string, unknown>): void {
  if (live && liveStatus === 'live') live.send(cmd);
}

function tableCard(t: Table): HTMLElement {
  const s = t.state;
  if (s.kind === 'playing') {
    return el(
      'article',
      { class: 'card play' },
      el('div', { class: 'row' }, el('h2', {}, `Table ${t.id}`), el('span', { class: 'tag' }, 'Playing')),
      el('div', {}, `${s.a} vs ${s.b}`),
      el('div', { class: 'score' }, el('span', {}, String(s.sa)), ` – ${s.sb}`),
      el('div', { class: 'fine' }, `Race to 5 · frame ${s.frame} of 9 at most`),
      el(
        'div',
        { class: 'actions' },
        el(
          'button',
          { class: 'btn ghost', type: 'button', onclick: () => winFrame(t.id, 'a') },
          `Frame won: ${s.a.split(' ')[0]}`,
        ),
        el(
          'button',
          { class: 'btn ghost', type: 'button', onclick: () => winFrame(t.id, 'b') },
          `Frame won: ${s.b.split(' ')[0]}`,
        ),
      ),
    );
  }
  if (s.kind === 'held') {
    const m = Math.floor(s.left / 60);
    const sec = String(s.left % 60).padStart(2, '0');
    return el(
      'article',
      { class: 'card held' },
      el(
        'div',
        { class: 'row' },
        el('h2', {}, `Table ${t.id}`),
        el('span', { class: 'tag gold' }, `Held for ${m}:${sec}`),
      ),
      el('strong', {}, `${s.a} vs ${s.b}`),
      el('div', { class: 'fine' }, 'Race to 5. Both alerted. Press Start when they sit down.'),
      el(
        'div',
        { class: 'actions' },
        el('button', { class: 'btn blue', type: 'button', onclick: () => startBoth(t.id) }, 'Start both'),
        el('button', { class: 'btn ghost', type: 'button', onclick: () => noShow(t.id) }, 'No-show'),
      ),
    );
  }
  if (s.kind === 'practice') {
    return el(
      'article',
      { class: 'card practice' },
      el('div', { class: 'row' }, el('h2', {}, `Table ${t.id}`), el('span', { class: 'tag' }, 'Practice')),
      el('div', {}, s.name),
      el('div', { class: 'score' }, el('span', {}, String(s.played)), ` / ${s.total}`),
      el('div', { class: 'fine' }, 'frames played'),
      el(
        'div',
        { class: 'actions' },
        el(
          'button',
          { class: 'btn yellow', type: 'button', onclick: () => framePlayed(t.id) },
          'Frame played',
        ),
      ),
    );
  }
  return el(
    'article',
    { class: 'card free' },
    el('div', { class: 'row' }, el('h2', {}, `Table ${t.id}`), el('span', { class: 'tag green' }, 'Free')),
    el('p', { class: 'fine' }, 'Next pair in the queue gets this table.'),
  );
}

function winFrame(id: number, who: 'a' | 'b'): void {
  tables = tables.map((t) => {
    if (t.id !== id || t.state.kind !== 'playing') return t;
    const s = t.state;
    const next = {
      ...s,
      sa: s.sa + (who === 'a' ? 1 : 0),
      sb: s.sb + (who === 'b' ? 1 : 0),
      frame: s.frame + 1,
    };
    if (next.sa >= 5 || next.sb >= 5) return { ...t, state: { kind: 'free' } };
    return { ...t, state: next };
  });
  send({ cmd: 'frame', tableId: String(id), winner: who });
  render();
}

function startBoth(id: number): void {
  tables = tables.map((t) => {
    if (t.id !== id || t.state.kind !== 'held') return t;
    const s = t.state;
    return { ...t, state: { kind: 'playing', a: s.a, b: s.b, sa: 0, sb: 0, frame: 1 } };
  });
  send({ cmd: 'start', tableId: String(id) });
  render();
}

function noShow(id: number): void {
  tables = tables.map((t) => (t.id === id ? { ...t, state: { kind: 'free' } } : t));
  send({ cmd: 'no_show', tableId: String(id) });
  render();
}

function framePlayed(id: number): void {
  tables = tables.map((t) => {
    if (t.id !== id || t.state.kind !== 'practice') return t;
    const played = t.state.played + 1;
    if (played >= t.state.total) return { ...t, state: { kind: 'free' } };
    return { ...t, state: { ...t.state, played } };
  });
  send({ cmd: 'frame', tableId: String(id) });
  render();
}

function makePractice(name: string): void {
  const free = tables.find((t) => t.state.kind === 'free');
  if (!free) return;
  tables = tables.map((t) =>
    t.id === free.id ? { ...t, state: { kind: 'practice', name, played: 0, total: 3 } } : t,
  );
  const idx = looking.findIndex((p) => p.name === name);
  if (idx >= 0) looking.splice(idx, 1);
  render();
}

function urgency(t: Table): number {
  if (t.state.kind === 'held') return 0;
  if (t.state.kind === 'playing') return 1;
  if (t.state.kind === 'practice') return 2;
  return 3;
}

function render(): void {
  const queue = el(
    'aside',
    { class: 'queue' },
    el('h2', {}, 'Queue'),
    el('div', { class: 'fine' }, `Pairs waiting for a table (${pair ? 1 : 0})`),
    pair
      ? el(
          'div',
          { class: 'person' },
          el(
            'div',
            {},
            el('strong', {}, `${pair.a} vs ${pair.b}`),
            el('div', { class: 'fine' }, `${pair.race} · ${pair.eta}`),
          ),
        )
      : null,
    el('h3', {}, `Looking for an opponent (${looking.length})`),
    ...looking.map((p) =>
      el(
        'div',
        { class: 'person' },
        el('div', {}, el('strong', {}, p.name), el('div', { class: 'fine' }, `waiting ${p.wait} min`)),
        el(
          'button',
          { class: 'btn ghost', type: 'button', onclick: () => makePractice(p.name) },
          'Make practice',
        ),
      ),
    ),
    el(
      'p',
      { class: 'fine', style: 'margin-top:24px' },
      'Two match players waiting are paired automatically in arrival order.',
    ),
  );
  const shell = el(
    'div',
    {},
    el(
      'header',
      { class: 'head' },
      el('div', {}, el('h1', {}, venueName), el('div', { class: 'staff' }, 'Staff: Marie')),
      el(
        'div',
        { class: 'tools' },
        el('span', { class: 'pill live' }, el('i', {}), liveStatus === 'live' ? 'Live' : 'Demo'),
        el(
          'button',
          {
            class: 'pill',
            type: 'button',
            onclick: () => {
              const on = document.body.classList.toggle('tv');
              (document.activeElement as HTMLElement | null)?.blur();
              void on;
              render();
            },
          },
          document.body.classList.contains('tv') ? 'Exit TV mode' : 'TV mode',
        ),
        el(
          'button',
          {
            id: 'signin',
            class: 'pill',
            type: 'button',
            onclick: () => {
              authOpen = true;
              render();
            },
          },
          session ? session.user.displayName : 'Sign in',
        ),
      ),
    ),
    el(
      'div',
      { class: 'layout' },
      el(
        'div',
        { class: 'tables' },
        ...[...tables]
          .sort((a, b) => urgency(a) - urgency(b) || a.id - b.id)
          .map(tableCard),
      ),
      queue,
    ),
  );
  fill(app, shell, authOpen ? loginSheet() : null);
}

function loginSheet(): HTMLElement {
  const u = el('input', { autocomplete: 'username', required: true, 'aria-label': 'Username' });
  const p = el('input', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    'aria-label': 'Password',
  });
  const err = el('div', { class: 'error', role: 'alert' }, authError);
  return el(
    'div',
    { class: 'sheet' },
    el(
      'form',
      {
        onsubmit: async (ev: Event) => {
          ev.preventDefault();
          try {
            session = await authRequest('login', { username: u.value.trim(), password: p.value });
            saveSession(session);
            authOpen = false;
            authError = '';
            connect();
          } catch {
            authError = 'Sign-in failed. The demo floor still works.';
            err.textContent = authError;
          }
        },
      },
      el('strong', {}, 'Staff sign in'),
      u,
      p,
      err,
      el('button', { class: 'btn blue', type: 'submit' }, 'Sign in'),
      el(
        'button',
        {
          class: 'btn ghost',
          type: 'button',
          onclick: () => {
            authOpen = false;
            render();
          },
        },
        'Keep the demo',
      ),
    ),
  );
}

function connect(): void {
  if (!session) return render();
  live?.close();
  live = connectLive({
    venueId,
    token: session.token,
    onStatus: (s) => {
      liveStatus = s;
      render();
    },
    onMessage: () => {
      /* The floor buttons stay local until a snapshot shape is mapped. Status shows the socket is up. */
    },
  });
  render();
}

setInterval(() => {
  let changed = false;
  tables = tables.map((t) => {
    if (t.state.kind !== 'held' || t.state.left <= 0) return t;
    changed = true;
    const left = t.state.left - 1;
    if (left <= 0) return { ...t, state: { kind: 'free' } };
    return { ...t, state: { ...t.state, left } };
  });
  if (changed && !authOpen) render();
}, 1000);

if (session) connect();
else render();
