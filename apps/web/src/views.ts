import { el } from './dom';
import {
  ALSO_PLAYING,
  BOARD_REST,
  FEATURED,
  FRAMES,
  PODIUM,
  PRICE_PER_FRAME,
  distanceLabel,
  fcfa,
  formatLabel,
  frameCap,
  maxCharge,
  visibleHalls,
  type FormatId,
  type Hall,
  type PlayMode,
  type Radius,
  type Screen,
} from './data';
import { streamProvider } from './stream';

const FORMATS: { id: FormatId; label: string }[] = [
  { id: 'open', label: 'Open play' },
  { id: 'r3', label: 'Race to 3' },
  { id: 'r4', label: 'Race to 4' },
  { id: 'r5', label: 'Race to 5' },
];

export interface Ui {
  screen: Screen;
  radius: Radius;
  mode: PlayMode;
  format: FormatId;
  initials: string;
  game: string;
  period: 'today' | 'week' | 'month' | 'all';
  remind: boolean;
  streamUrl: string;
  showWatch: boolean;
  filmOk: boolean;
  saved: boolean;
  readyLeft: string;
  queuePlayers: number;
  practice: boolean;
  scoreOpen: boolean;
  message: string;
  phase: 'browse' | 'queue' | 'held' | 'playing';
  confirmRelease: boolean;
  go: (screen: Screen) => void;
  setRadius: (r: Radius) => void;
  setMode: (m: PlayMode) => void;
  setFormat: (f: FormatId) => void;
  buy: () => void;
  leave: () => void;
  alone: () => void;
  onMyWay: () => void;
  cannot: () => void;
  setGame: (g: string) => void;
  setPeriod: (p: Ui['period']) => void;
  toggleScore: () => void;
  submitScore: (game: string, score: number) => void;
  remindMe: () => void;
  setStream: (v: string) => void;
  toggleWatch: () => void;
  toggleFilm: () => void;
  publish: () => void;
  openAuth: () => void;
}

function pin(): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '16');
  s.setAttribute('height', '16');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute(
    'd',
    'M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5z',
  );
  s.append(p);
  return s;
}

function ball(cls: string, text = ''): HTMLElement {
  return el('span', { class: `ball ${cls}`, 'aria-hidden': 'true' }, text);
}

function livePill(): HTMLElement {
  return el('span', { class: 'live-pill' }, el('i', {}), 'Live');
}

export function header(ui: Ui): HTMLElement {
  if (ui.screen === 'ticket') {
    return el(
      'div',
      { class: 'top' },
      el('button', { class: 'back', type: 'button', onclick: () => ui.go('play') }, '‹', 'Bastos Break Room'),
    );
  }
  if (ui.screen === 'watch') {
    return el(
      'div',
      { class: 'top' },
      el('button', { class: 'back', type: 'button', onclick: () => ui.go('live') }, '‹'),
      livePill(),
    );
  }
  if (ui.screen === 'settings') {
    return el('div', { class: 'fine' }, 'Essos Rack & Roll · organizer');
  }
  if (ui.screen === 'board') {
    return el(
      'div',
      { class: 'top' },
      el('h1', { style: 'margin:0;font-size:1.85rem' }, 'Leaderboard'),
      livePill(),
    );
  }
  if (ui.screen === 'live') return el('div', {});
  return el(
    'div',
    { class: 'top' },
    el('div', { class: 'brand' }, 'CueSync'),
    ui.screen === 'play'
      ? el(
          'button',
          { class: 'avatar', type: 'button', onclick: ui.openAuth, 'aria-label': 'Account' },
          ui.initials,
        )
      : livePill(),
  );
}

function hallCard(h: Hall, ui: Ui): HTMLElement {
  const featured = h.id === 'bastos';
  const meta = h.full
    ? `${h.area} · ${h.tables} tables`
    : `${h.area} · ${h.tables} tables${h.detail ? ` · ${h.detail}` : ''}`;
  const status = h.full
    ? el(
        'div',
        { class: 'status bad' },
        el('i', { class: 'dot busy' }),
        `Full · 4 waiting, about ${h.waitMin} min`,
      )
    : el(
        'div',
        { class: 'status' },
        el('span', { class: 'dots' }, ...h.dots.map((d) => el('i', { class: `dot ${d}` }))),
        `${h.free} of ${h.tables} tables free${h.playersHere ? ` · ${h.playersHere} players here` : ''}`,
      );
  return el(
    'article',
    { class: featured ? 'hall featured' : 'hall' },
    el(
      'button',
      {
        class: 'hall-open',
        type: 'button',
        disabled: h.full,
        onclick: () => ui.go('ticket'),
      },
      el(
        'div',
        { class: 'hall-head' },
        el('h3', {}, h.name),
        el('div', { class: 'dist' }, distanceLabel(h.distanceM)),
      ),
      el('div', { class: 'meta' }, meta),
      status,
    ),
    el(
      'a',
      {
        class: 'dir',
        href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(h.name + ' Yaounde')}`,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      'Directions',
    ),
  );
}

export function sessionStrip(ui: Ui): HTMLElement | null {
  if (ui.phase === 'browse') return null;
  if (ui.phase === 'queue') {
    return el(
      'button',
      { class: 'strip', type: 'button', onclick: () => ui.go('queue') },
      el('div', {}, el('small', {}, 'In the queue'), el('b', {}, formatLabel(ui.format))),
      el('span', { class: 'mini' }, 'View'),
    );
  }
  const playing = ui.phase === 'playing';
  return el(
    'button',
    { class: 'strip', type: 'button', onclick: () => ui.go('ready') },
    el(
      'div',
      {},
      el('small', {}, playing ? 'You are at the table' : 'Table held for you'),
      el('b', {}, playing ? '2' : ui.readyLeft),
    ),
    el('span', { class: 'mini' }, playing ? 'Open' : 'On my way'),
  );
}

export function playView(ui: Ui): HTMLElement {
  const halls = visibleHalls(ui.radius);
  const chip = (id: Radius, label: string) =>
    el(
      'button',
      { class: ui.radius === id ? 'chip on' : 'chip', type: 'button', onclick: () => ui.setRadius(id) },
      label,
    );
  return el(
    'div',
    {},
    el('h1', {}, 'Pool halls near you'),
    el('div', { class: 'loc' }, pin(), 'Using your location: Bastos, Yaoundé'),
    el(
      'div',
      { class: 'chips' },
      chip('5', 'Within 5 km'),
      chip('10', 'Within 10 km'),
      chip('open', 'Open now'),
    ),
    el('div', { class: 'stack' }, ...halls.map((h) => hallCard(h, ui))),
  );
}

export function ticketView(ui: Ui): HTMLElement {
  const cap = frameCap(ui.format);
  const charge = maxCharge(ui.format);
  const choice = (mode: PlayMode, title: string, copy: string, balls: HTMLElement) =>
    el(
      'button',
      { class: ui.mode === mode ? 'choice on' : 'choice', type: 'button', onclick: () => ui.setMode(mode) },
      balls,
      el('strong', {}, title),
      el('span', {}, copy),
    );
  const fmt = (id: FormatId, label: string) =>
    el(
      'button',
      { class: ui.format === id ? 'chip on' : 'chip', type: 'button', onclick: () => ui.setFormat(id) },
      label,
    );
  return el(
    'div',
    {},
    el('h1', {}, 'Get your ticket'),
    el(
      'div',
      { class: 'choices' },
      choice(
        'match',
        'Match',
        'We find a second player. You share the table.',
        el('span', { class: 'pair' }, ball('y'), ball('b')),
      ),
      choice('practice', 'Practice', 'The table is yours. No opponent.', ball('r')),
    ),
    el('div', { class: 'chips', style: 'margin-top:12px' }, ...FORMATS.map((f) => fmt(f.id, f.label))),
    el(
      'p',
      { class: 'fine' },
      charge === null
        ? 'Open play is 30, 60, or 120 minutes.'
        : `Up to ${cap} frames. You pay ${fcfa(PRICE_PER_FRAME)} FCFA for each frame played.`,
    ),
    el('div', { class: 'up' }, charge === null ? 'By the minute' : `${fcfa(charge)} FCFA`),
    el(
      'div',
      { class: 'pay', style: 'margin-top:12px' },
      el('strong', {}, 'Mobile Money'),
      el('small', {}, 'No charge in this demo'),
    ),
    ui.message ? el('p', { class: 'error', role: 'alert' }, ui.message) : null,
    el(
      'button',
      { class: 'btn blue block', type: 'button', style: 'margin-top:12px', onclick: ui.buy },
      ui.mode === 'practice' ? 'Take a practice table' : 'Join the queue',
    ),
  );
}

export function queueView(ui: Ui): HTMLElement {
  return el(
    'div',
    {},
    el('div', { class: 'fine' }, 'Bastos Break Room'),
    el('h1', {}, 'Finding you an opponent'),
    el(
      'div',
      { class: 'table-art' },
      el(
        'div',
        { class: 'felt', 'aria-hidden': 'true' },
        el('i', { class: 'cueball' }),
        el('span', { class: 'rack' }),
      ),
      el(
        'div',
        { class: 'two', style: 'margin-top:12px' },
        el(
          'div',
          { class: 'seat' },
          ball('y', 'JE'),
          el('div', { class: 'who' }, 'You', el('small', {}, 'Match')),
        ),
        el(
          'div',
          { class: 'seat ghost' },
          ball('q', '?'),
          el('div', { class: 'who' }, 'Opponent', el('small', {}, 'Not here yet')),
        ),
      ),
    ),
    el(
      'div',
      { class: 'note', style: 'margin-top:12px' },
      el(
        'div',
        {},
        '2 tables are free, so as soon as one more Match player checks in you both get a table. We will alert you.',
      ),
    ),
    el(
      'div',
      { class: 'two', style: 'margin-top:12px' },
      el('div', { class: 'stat' }, el('b', {}, String(ui.queuePlayers)), el('div', {}, 'players here now')),
      el(
        'div',
        { class: 'stat' },
        el('b', {}, formatLabel(ui.format)),
        el('div', { class: 'fine' }, 'your match format'),
      ),
    ),
    el(
      'button',
      { class: 'btn line block', type: 'button', style: 'margin-top:14px', onclick: ui.alone },
      'Play alone on a table instead',
    ),
    el(
      'div',
      { class: 'center' },
      el('button', { class: 'btn text', type: 'button', onclick: ui.leave }, 'Leave the queue'),
    ),
    el(
      'p',
      { class: 'fine center' },
      'You can close the app. Your place is kept and the phone alerts you when a table is ready.',
    ),
    ui.message ? el('p', { class: 'fine center' }, ui.message) : null,
  );
}

export function readyView(ui: Ui): HTMLElement {
  const opponent = ui.practice ? 'Practice' : 'Ngono P.';
  const mark = ui.practice ? 'PR' : 'NP';
  return el(
    'div',
    {},
    el('div', { class: 'fine' }, 'Bastos Break Room'),
    el('h1', {}, 'Your table is ready'),
    el(
      'div',
      { class: 'ready-row' },
      ball('lg', '2'),
      el(
        'div',
        {},
        'Go to table 2, next to the window. ',
        el('span', { class: 'gold' }, `Arrive within ${ui.readyLeft}`),
        ' or you lose it.',
      ),
    ),
    el(
      'div',
      { class: 'matchup' },
      el('div', { class: 'fine' }, 'You are playing'),
      el(
        'div',
        { class: 'players' },
        el('div', { class: 'pill-player' }, ball('y', 'JE'), 'You'),
        el('div', { class: 'vs' }, 'VS'),
        el('div', { class: 'pill-player' }, opponent, ball('b', mark)),
      ),
      el(
        'div',
        { class: 'split' },
        el(
          'div',
          { class: 'soft' },
          el('b', {}, ui.practice ? 'Practice' : formatLabel(ui.format)),
          ui.practice ? 'the table is yours' : 'first to win 5 frames, 9 at most',
        ),
        el('div', { class: 'soft' }, el('b', {}, 'Per frame'), 'each pays only the frames played'),
      ),
    ),
    el(
      'button',
      { class: 'btn yellow block', type: 'button', style: 'margin-top:16px', onclick: ui.onMyWay },
      'I am on my way',
    ),
    ui.confirmRelease ? el('p', { class: 'center' }, 'Release table 2? The next pair gets it.') : null,
    el(
      'div',
      { class: 'center' },
      el(
        'button',
        { class: 'btn text', type: 'button', onclick: ui.cannot },
        ui.confirmRelease ? 'Release the table' : 'I cannot make it',
      ),
    ),
    ui.message ? el('p', { class: 'center' }, ui.message) : null,
  );
}

export function boardView(ui: Ui): HTMLElement {
  const games = ['All games', '8-ball', '9-ball', 'Snooker'];
  const periods: { id: Ui['period']; label: string }[] = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This week' },
    { id: 'month', label: 'Month' },
    { id: 'all', label: 'All time' },
  ];
  const colors = ['b', 'y', 'r'];
  const form = ui.scoreOpen
    ? el(
        'form',
        {
          class: 'card',
          onsubmit: (ev: Event) => {
            ev.preventDefault();
            const data = new FormData(ev.target as HTMLFormElement);
            const n = Math.floor(Number(data.get('score')));
            const game = String(data.get('game') ?? '8-ball');
            if (n >= 1 && n <= 500) ui.submitScore(game, n);
          },
        },
        el(
          'label',
          { class: 'field' },
          'Game',
          el(
            'select',
            { name: 'game' },
            el('option', { value: '8-ball' }, '8-ball'),
            el('option', { value: '9-ball' }, '9-ball'),
            el('option', { value: 'snooker' }, 'Snooker'),
          ),
        ),
        el(
          'label',
          { class: 'field' },
          'Score',
          el('input', {
            name: 'score',
            type: 'number',
            min: '1',
            max: '500',
            required: true,
            inputmode: 'numeric',
          }),
        ),
        el('button', { class: 'btn blue block', type: 'submit' }, 'Send score'),
      )
    : null;
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'chips' },
      ...games.map((g) =>
        el(
          'button',
          {
            class: ui.game === g ? 'chip on' : 'chip',
            type: 'button',
            onclick: () => ui.setGame(g),
          },
          g,
        ),
      ),
    ),
    el(
      'div',
      { class: 'chips', style: 'margin-top:10px' },
      ...periods.map((p) =>
        el(
          'button',
          {
            class: ui.period === p.id ? 'chip on' : 'chip',
            type: 'button',
            onclick: () => ui.setPeriod(p.id),
          },
          p.label,
        ),
      ),
    ),
    el(
      'div',
      { class: 'podium', style: 'margin-top:14px' },
      ...PODIUM.map((p, i) =>
        el(
          'div',
          {},
          ball(i === 1 ? 'pod gold y' : `pod ${colors[i]}`, String(p.rank)),
          el('div', { class: 'name' }, p.name),
          el('div', { class: i === 1 ? 'pts gold' : 'pts' }, String(p.score)),
        ),
      ),
    ),
    el(
      'div',
      { class: 'stack' },
      ...BOARD_REST.filter((r) => r.rank < 12).map((r) =>
        el(
          'div',
          { class: 'row' },
          el('span', {}, el('span', { class: 'rank' }, String(r.rank)), ' ', r.name),
          el('span', { class: 'score' }, String(r.score)),
        ),
      ),
      el('div', { class: 'gap-note' }, '…  8 to 11'),
      el(
        'div',
        { class: 'row you' },
        el('span', {}, el('span', { class: 'rank' }, '12'), ' You'),
        el('span', { class: 'score' }, '142'),
      ),
    ),
    el('p', {}, 'You are #12 of 85, ahead of 86% of players this week.'),
    form,
    el(
      'button',
      { class: 'btn blue block', type: 'button', onclick: ui.toggleScore },
      ui.scoreOpen ? 'Close' : 'Submit a score',
    ),
    ui.message ? el('p', { class: 'okmsg center' }, ui.message) : null,
    el('p', { class: 'fine center' }, 'Works offline. Sent as soon as you have signal.'),
  );
}

export function liveView(ui: Ui): HTMLElement {
  const f = FEATURED;
  return el(
    'div',
    {},
    el('h1', {}, 'Live now'),
    el('p', { class: 'fine' }, 'Matches and tournaments happening in Yaoundé.'),
    el(
      'div',
      { class: 'live-card' },
      el('div', { class: 'kicker' }, el('span', { class: 'badge' }, '● Live'), f.venue),
      el('div', { style: 'margin-top:8px' }, f.title),
      el(
        'div',
        { class: 'scoreline' },
        el('div', {}, f.a, el('div', { class: 'n gold' }, String(f.scoreA))),
        el('div', { class: 'dash' }, '–'),
        el('div', { class: 'right' }, el('div', { class: 'n' }, String(f.scoreB)), f.b),
      ),
      el(
        'button',
        { class: 'btn yellow block', type: 'button', onclick: () => ui.go('watch') },
        '▶  Watch the video stream',
      ),
    ),
    el('h2', {}, 'Also playing (score only)'),
    ...ALSO_PLAYING.map((m) =>
      el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'between' },
          el('div', {}, el('strong', {}, `${m.a} vs ${m.b}`), el('div', { class: 'fine' }, m.venue)),
          el('strong', {}, `${m.scoreA} – ${m.scoreB}`),
        ),
      ),
    ),
    el('h2', {}, 'Coming up'),
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'between' },
        el(
          'div',
          {},
          el('strong', {}, 'Mvog-Ada Friday Cup'),
          el('div', { class: 'fine' }, 'Friday 20:00 · Race to 4 · 16 players'),
        ),
        el('span', { class: 'fine' }, 'Video planned'),
      ),
      el(
        'button',
        { class: 'btn line block', type: 'button', style: 'margin-top:10px', onclick: ui.remindMe },
        ui.remind ? 'Reminder set' : 'Remind me',
      ),
    ),
  );
}

export function watchView(ui: Ui): HTMLElement {
  const provider = streamProvider(ui.streamUrl);
  const href = provider && ui.showWatch ? ui.streamUrl : '';
  return el(
    'div',
    {},
    el('div', { class: 'fine' }, 'Essos Open · Semi-final · Race to 5'),
    el('h1', {}, 'Mbarga T. vs Eric N.'),
    el(
      'div',
      { class: 'live-card' },
      el(
        'div',
        { class: 'scoreline' },
        el('div', { class: 'n gold' }, '3'),
        el('div', { class: 'n' }, '–'),
        el('div', { class: 'n' }, '2'),
      ),
      el('div', { class: 'between' }, el('span', {}, 'Mbarga T.'), el('span', {}, 'Eric N.')),
      el('p', { class: 'fine' }, 'Frame 6 in progress · first to 5 wins · updated just now'),
    ),
    href
      ? el(
          'a',
          {
            class: 'btn blue block',
            style: 'margin-top:12px',
            href,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          provider === 'youtube' ? '▶  Watch live on YouTube' : '▶  Watch live on Facebook',
        )
      : el(
          'button',
          { class: 'btn blue block', type: 'button', disabled: true, style: 'margin-top:12px' },
          'Watch is off',
        ),
    el(
      'p',
      { class: 'fine' },
      'Opens the video in the Facebook or YouTube app. Video uses mobile data. This score keeps updating here without video.',
    ),
    el('h2', {}, 'Frame by frame'),
    el(
      'div',
      { class: 'frames' },
      ...FRAMES.map((f) =>
        el('div', { class: 'frame' }, el('span', {}, `Frame ${f.n}`), el('strong', {}, f.winner)),
      ),
    ),
    el(
      'div',
      { class: 'note', style: 'margin-top:12px' },
      'The winner plays the final against the winner of Aïcha B. vs Paul O. (1 – 1 right now).',
    ),
    el(
      'button',
      { class: 'btn line block', type: 'button', style: 'margin-top:14px', onclick: () => ui.go('live') },
      'See all live matches',
    ),
  );
}

export function settingsView(ui: Ui): HTMLElement {
  const provider = streamProvider(ui.streamUrl);
  return el(
    'div',
    {},
    el('h1', {}, 'Tournament settings'),
    el(
      'label',
      { class: 'field' },
      'Name',
      el('input', { type: 'text', value: 'Essos Open', maxlength: 60, readonly: true }),
    ),
    el('h2', {}, 'Format'),
    el(
      'div',
      { class: 'chips' },
      ...FORMATS.filter((f) => f.id !== 'open').map((f) =>
        el(
          'button',
          {
            class: ui.format === f.id ? 'chip on' : 'chip',
            type: 'button',
            onclick: () => ui.setFormat(f.id),
          },
          f.label,
        ),
      ),
    ),
    el(
      'div',
      { class: 'card', style: 'margin-top:14px' },
      el('strong', {}, 'Video stream'),
      el('div', { class: 'fine' }, 'Link to your Facebook Live or YouTube Live'),
      el('input', {
        id: 'stream-url',
        type: 'url',
        class: provider ? 'ok' : '',
        value: ui.streamUrl,
        maxlength: 300,
        spellcheck: 'false',
        autocomplete: 'off',
        oninput: (ev: Event) => ui.setStream((ev.target as HTMLInputElement).value),
      }),
      el(
        'div',
        { id: 'stream-status', class: provider ? 'okmsg' : 'error' },
        provider
          ? `Link accepted: ${provider === 'facebook' ? 'Facebook' : 'YouTube'}`
          : 'Only Facebook and YouTube https links are accepted.',
      ),
      el(
        'p',
        { class: 'fine' },
        'Only Facebook and YouTube links are accepted, so players are never sent to unknown sites. You start the video yourself on your phone or computer.',
      ),
      el(
        'div',
        { class: 'between', style: 'margin-top:8px' },
        el(
          'div',
          {},
          el('strong', {}, 'Show the Watch button'),
          el(
            'div',
            { class: 'fine' },
            'Turn it off when you are not streaming. The live score always shows.',
          ),
        ),
        el(
          'button',
          {
            class: ui.showWatch ? 'toggle on' : 'toggle',
            type: 'button',
            role: 'switch',
            'aria-checked': ui.showWatch ? 'true' : 'false',
            onclick: ui.toggleWatch,
          },
          el('i', {}),
        ),
      ),
    ),
    el(
      'label',
      { class: 'check' },
      el('input', {
        type: 'checkbox',
        checked: ui.filmOk,
        onchange: ui.toggleFilm,
      }),
      el(
        'span',
        {},
        el('strong', {}, 'Players agree to be filmed. '),
        'Entrants see this when they register and must accept it to enter.',
      ),
    ),
    ui.saved ? el('p', { class: 'okmsg' }, 'Saved. The watch button follows this link.') : null,
    !ui.filmOk ? el('p', { class: 'error' }, 'Entrants must accept filming before you can publish.') : null,
    el(
      'button',
      {
        id: 'publish-btn',
        class: 'btn blue block',
        type: 'button',
        style: 'margin-top:16px',
        disabled: !provider || !ui.filmOk,
        onclick: ui.publish,
      },
      'Save and publish',
    ),
  );
}

export function nav(ui: Ui): HTMLElement {
  const item = (screen: Screen, label: string) =>
    el(
      'button',
      {
        type: 'button',
        'aria-current': ui.screen === screen ? 'page' : false,
        onclick: () => ui.go(screen),
      },
      label,
    );
  return el(
    'nav',
    { class: 'nav' },
    item('play', 'Play'),
    item('live', 'Live'),
    item('board', 'Leaderboard'),
  );
}

export function showsNav(screen: Screen): boolean {
  return screen === 'play' || screen === 'live' || screen === 'board';
}
