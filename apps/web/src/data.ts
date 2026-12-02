export type PlayMode = 'match' | 'practice';
export type FormatId = 'open' | 'r3' | 'r4' | 'r5';
export type Radius = '5' | '10' | 'open';
export type Screen = 'play' | 'ticket' | 'queue' | 'ready' | 'live' | 'watch' | 'board' | 'settings';

export interface Hall {
  id: string;
  venueId: string;
  name: string;
  area: string;
  tables: number;
  free: number;
  playersHere: number;
  distanceM: number;
  detail: string;
  full: boolean;
  waitMin: number | null;
  dots: Array<'free' | 'busy'>;
}

/** Presentation catalog for the Yaoundé demo. venueId matches the shared service catalog. */
export const HALLS: readonly Hall[] = [
  {
    id: 'bastos',
    venueId: 'v-bastos',
    name: 'Bastos Break Room',
    area: 'Bastos',
    tables: 4,
    free: 2,
    playersHere: 3,
    distanceM: 650,
    detail: 'open until midnight',
    full: false,
    waitMin: null,
    dots: ['free', 'free', 'busy', 'busy'],
  },
  {
    id: 'mvog',
    venueId: 'v-mvogada',
    name: 'Mvog-Ada Cue Club',
    area: 'Mvog-Ada',
    tables: 2,
    free: 0,
    playersHere: 0,
    distanceM: 2100,
    detail: '',
    full: true,
    waitMin: 25,
    dots: ['busy'],
  },
  {
    id: 'essos',
    venueId: 'v-essos',
    name: 'Essos Rack & Roll',
    area: 'Essos',
    tables: 6,
    free: 4,
    playersHere: 0,
    distanceM: 3400,
    detail: 'tournaments',
    full: false,
    waitMin: null,
    dots: ['free', 'free', 'free', 'free', 'busy', 'busy'],
  },
  {
    id: 'omni',
    venueId: 'v-omnisports',
    name: 'Cue & Co Omnisports',
    area: 'Omnisports',
    tables: 3,
    free: 1,
    playersHere: 2,
    distanceM: 8200,
    detail: 'open until 23:00',
    full: false,
    waitMin: null,
    dots: ['free', 'busy', 'busy'],
  },
];

export const PRICE_PER_FRAME = 400;

export function frameCap(format: FormatId): number | null {
  if (format === 'r3') return 5;
  if (format === 'r4') return 7;
  if (format === 'r5') return 9;
  return null;
}

/** Race to N is a best of (2N-1). Open play is billed by time, so there is no frame cap. */
export function maxCharge(format: FormatId): number | null {
  const cap = frameCap(format);
  return cap === null ? null : cap * PRICE_PER_FRAME;
}

export function formatLabel(format: FormatId): string {
  if (format === 'open') return 'Open play';
  if (format === 'r3') return 'Race to 3';
  if (format === 'r4') return 'Race to 4';
  return 'Race to 5';
}

export function distanceLabel(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  const km = meters / 1000;
  return `${km.toFixed(1)} km`;
}

export function fcfa(amount: number): string {
  return amount.toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ');
}

export function visibleHalls(radius: Radius): Hall[] {
  return HALLS.filter((h) => {
    if (radius === 'open') return !h.full;
    const km = radius === '5' ? 5 : 10;
    return h.distanceM <= km * 1000;
  });
}

export interface BoardRow {
  rank: number;
  name: string;
  score: number;
  you?: boolean;
}

export const PODIUM: readonly BoardRow[] = [
  { rank: 2, name: 'Ngono P.', score: 310 },
  { rank: 1, name: 'Mbarga T.', score: 388 },
  { rank: 3, name: 'Aïcha B.', score: 274 },
];

export const BOARD_REST: readonly BoardRow[] = [
  { rank: 4, name: 'Eric N.', score: 251 },
  { rank: 5, name: 'Sandrine K.', score: 240 },
  { rank: 6, name: 'Paul O.', score: 226 },
  { rank: 7, name: 'Fabrice M.', score: 219 },
  { rank: 12, name: 'You', score: 142, you: true },
];

export interface LiveMatch {
  id: string;
  venue: string;
  title: string;
  a: string;
  b: string;
  scoreA: number;
  scoreB: number;
  video: boolean;
}

export const FEATURED: LiveMatch = {
  id: 'essos-sf',
  venue: 'Essos Rack & Roll · Table 2',
  title: 'Essos Open · Semi-final · Race to 5',
  a: 'Mbarga T.',
  b: 'Eric N.',
  scoreA: 3,
  scoreB: 2,
  video: true,
};

export const ALSO_PLAYING: readonly LiveMatch[] = [
  {
    id: 'essos-t3',
    venue: 'Essos Open · Semi-final · Table 3',
    title: '',
    a: 'Aïcha B.',
    b: 'Paul O.',
    scoreA: 1,
    scoreB: 1,
    video: false,
  },
  {
    id: 'bastos-r3',
    venue: 'Bastos Break Room · Race to 3',
    title: '',
    a: 'Fabrice M.',
    b: 'Nadine T.',
    scoreA: 2,
    scoreB: 0,
    video: false,
  },
];

export const FRAMES: readonly { n: number; winner: string }[] = [
  { n: 1, winner: 'Mbarga T.' },
  { n: 2, winner: 'Eric N.' },
  { n: 3, winner: 'Mbarga T.' },
  { n: 4, winner: 'Eric N.' },
  { n: 5, winner: 'Mbarga T.' },
];
