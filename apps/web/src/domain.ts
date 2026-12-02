/** Domaine CueSync aligné sur le cahier des charges (FCFA, FECABI, caisse unique). */

import { streamProvider, type StreamProvider } from './stream';

export type Dimension = 'NORMAL' | 'TWELVE_FEET';
export type TableStatus = 'FREE' | 'OCCUPIED' | 'ENDING_SOON' | 'TOURNAMENT';
export type Pay = 'CASH' | 'ORANGE' | 'MTN' | 'LOYALTY';
export type TxType = 'TICKET_GAMES' | 'TICKET_TIME' | 'TOURNAMENT_FEE';

export interface Player {
  id: string;
  phone: string;
  fullName: string;
  nickname: string;
  city: string;
  region: string;
  fecabiLicense: string;
  isVerifiedPro: boolean;
}

export interface Venue {
  id: string;
  ownerId: string;
  name: string;
  city: string;
  region: string;
  neighborhood: string;
  lat: number;
  lng: number;
  loyaltyThreshold: number;
  hours: string;
  coverNote: string;
  /** Rue réelle, seulement si elle a été enregistrée. Jamais inventée. */
  address?: string;
  /** Numéro réel de la salle. Absent tant qu’il n’est pas connu. */
  phone?: string;
  /** Vrai uniquement pour une salle d’exemple. Les salles réelles omettent le champ ou le mettent à faux. */
  sample?: boolean;
  /** Vrai quand la salle n’a pas donné de coordonnées : Yaoundé sert de repli. */
  geoFallback?: boolean;
  /** Destination Facebook ou TikTok. Ce n’est pas la preuve qu’un direct est en cours. */
  liveUrl: string;
  /** Le gérant l’allume et l’éteint. Absent dans les anciennes sauvegardes : éteint. */
  liveOn: boolean;
  subscriptionPlan: 'essai' | 'salle';
}

export interface Table {
  id: string;
  venueId: string;
  name: string;
  dimension: Dimension;
  unitPrice: number;
  unitQuantity: number;
  status: TableStatus;
  remainingGames: number | null;
  expiresAt: number | null;
  playerId: string | null;
  alerted: boolean;
}

export interface Tx {
  id: string;
  venueId: string;
  tableId: string | null;
  playerId: string | null;
  type: TxType;
  amount: number;
  payment: Pay;
  remainingGames: number | null;
  expiresAt: number | null;
  createdAt: number;
}

export interface Loyalty {
  venueId: string;
  playerId: string;
  ticketsCount: number;
  rewardsAvailable: number;
  rewardsUsed: number;
}

export interface Shift {
  id: string;
  venueId: string;
  openedAt: number;
  closedAt: number | null;
  expected: number;
  declared: number | null;
  notes: string;
}

export interface Tournament {
  id: string;
  venueId: string;
  title: string;
  status: 'DRAFT' | 'ONGOING' | 'COMPLETED';
  liveUrl: string;
  startDate: string;
  /** Lien public du tableau. Absent des anciens enregistrements d’exemple. */
  publicId?: string;
}

export interface TMatch {
  id: string;
  tournamentId: string;
  round: number;
  order: number;
  player1Id: string | null;
  player2Id: string | null;
  winnerId: string | null;
  status: 'WAIT' | 'READY' | 'DONE';
}

export interface Score {
  id: string;
  playerId: string;
  venueId: string;
  tournamentId: string;
  seasonYear: number;
  points: number;
  createdAt: number;
}

export interface NewsPost {
  id: string;
  title: string;
  summary: string;
  externalUrl: string;
  tag: 'FECABI' | 'TOURNOI';
  publishedAt: string;
}

export interface Waiter {
  id: string;
  venueId: string;
  name: string;
}

export type AccountRole = 'joueur' | 'salle';

/**
 * Compte téléphone tenu par le serveur. Le mot de passe n’est pas dans le navigateur.
 * Le même numéro ouvre l’espace joueur et, s’il a une salle, l’espace salle.
 */
export interface Account {
  id: string;
  phone: string;
  playerId: string;
  venueId: string | null;
}

export interface Db {
  players: Player[];
  venues: Venue[];
  tables: Table[];
  txs: Tx[];
  loyalty: Loyalty[];
  shifts: Shift[];
  tournaments: Tournament[];
  matches: TMatch[];
  scores: Score[];
  news: NewsPost[];
  waitlist: Waiter[];
  accounts: Account[];
  session: { playerId: string | null; adminVenueId: string | null };
}

const KEY = 'cuesync.cahier.v1';

/** Salles d’exemple du premier jeu de données. Un autre nom sur le même id n’est pas marqué. */
const KNOWN_SAMPLES: Record<string, string> = {
  'v-bastos': 'Bastos Break Room',
  'v-essos': 'Essos Rack & Roll',
  'v-akka': 'Akwa Snooker House',
};

export function noteSampleHall(venue: { id: string; name: string; sample?: boolean }): void {
  if (venue.sample === false) return;
  if (KNOWN_SAMPLES[venue.id] === venue.name) venue.sample = true;
}

export function fcfa(n: number): string {
  return `${n.toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} FCFA`;
}

/** Lien Google Maps (origine + destination). Pas d’intégration, pas de clé. */
export function directionsUrl(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  mode: 'driving' | 'walking' = 'driving',
): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lng}&destination=${destination.lat},${destination.lng}&travelmode=${mode}`;
}

/** Autre salle la plus proche du point donné. N’invente pas de lieu. */
export function nearestVenue<T extends { id: string; lat: number; lng: number }>(
  venues: readonly T[],
  origin: { lat: number; lng: number },
  exceptId: string,
): T | null {
  let best: T | null = null;
  let bestKm = Infinity;
  for (const venue of venues) {
    if (venue.id === exceptId) continue;
    const km = kmBetween(origin, venue);
    if (km < bestKm) {
      best = venue;
      bestKm = km;
    }
  }
  return best;
}

/** `tel:` seulement si le numéro est composé de chiffres. Sinon on n’appelle pas. */
export function telHref(phone: string): string | null {
  const compact = phone.replace(/[\s.-]/g, '');
  if (!/^\+?\d{8,15}$/.test(compact)) return null;
  return `tel:${compact}`;
}

/**
 * Salle du classement « Salle » : table en cours, sinon salle où le joueur a le plus de points,
 * sinon une salle où il a une fidélité. Pas de salle par défaut inventée.
 */
export function homeVenueId(db: Db, playerId: string, year: number): string | null {
  const active = db.tables.find((t) => t.playerId === playerId && t.status !== 'FREE');
  if (active) return active.venueId;
  const totals = new Map<string, number>();
  for (const score of db.scores) {
    if (score.playerId !== playerId || score.seasonYear !== year) continue;
    totals.set(score.venueId, (totals.get(score.venueId) ?? 0) + score.points);
  }
  const best = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  return db.loyalty.find((row) => row.playerId === playerId)?.venueId ?? null;
}

export function roundTitle(matchesInRound: number): string {
  if (matchesInRound === 1) return 'Finale';
  if (matchesInRound === 2) return 'Demi-finales';
  if (matchesInRound === 4) return 'Quarts de finale';
  if (matchesInRound === 8) return 'Huitièmes de finale';
  return `Tour de ${matchesInRound * 2}`;
}

export function posterRows(
  db: Db,
  matches: TMatch[],
): { round: string; left: string; right: string; winner: string | null }[] {
  const counts = new Map<number, number>();
  for (const match of matches) counts.set(match.round, (counts.get(match.round) ?? 0) + 1);
  const name = (playerId: string | null) => (playerId ? playerName(db, playerId) : 'Exempt');
  return [...matches]
    .sort((a, b) => a.round - b.round || a.order - b.order)
    .map((match) => ({
      round: roundTitle(counts.get(match.round) ?? 1),
      left: name(match.player1Id),
      right: name(match.player2Id),
      winner: match.winnerId ? playerName(db, match.winnerId) : null,
    }));
}

/** Texte d’affiche, élimination directe seulement. Aucun numéro de téléphone. */
export function posterText(input: {
  title: string;
  venue: string;
  date: string;
  players: number;
  rows: { round: string; left: string; right: string; winner: string | null }[];
}): string {
  const head = [
    input.title,
    [input.venue, input.date].filter(Boolean).join(' · '),
    'Élimination directe',
    `${input.players} joueurs`,
  ];
  const body = input.rows.map((row) => {
    const pair = `${row.left} / ${row.right}`;
    return row.winner ? `${row.round} — ${pair} — ${row.winner}` : `${row.round} — ${pair}`;
  });
  return [...head, '', ...body].join('\n');
}

export function whatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function id(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

export function nextPow2(n: number): number {
  const size = Math.min(64, Math.max(4, 2 ** Math.ceil(Math.log2(Math.max(n, 2)))));
  return size;
}

export function shuffle<T>(items: T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = swap;
  }
  return copy;
}

/** Tableau à élimination directe. Les places vides sont des exempts (byes). */
export function buildBracket(tournamentId: string, playerIds: string[], rng?: () => number): TMatch[] {
  const seeded = shuffle(playerIds.filter(Boolean), rng);
  const size = nextPow2(seeded.length);
  const slots: (string | null)[] = [...seeded];
  while (slots.length < size) slots.push(null);
  const matches: TMatch[] = [];
  const rounds = Math.log2(size);
  for (let round = 1; round <= rounds; round++) {
    const count = size / 2 ** round;
    for (let order = 0; order < count; order++) {
      const player1Id = round === 1 ? (slots[order * 2] ?? null) : null;
      const player2Id = round === 1 ? (slots[order * 2 + 1] ?? null) : null;
      const byeWinner = player1Id && !player2Id ? player1Id : player2Id && !player1Id ? player2Id : null;
      matches.push({
        id: id('m'),
        tournamentId,
        round,
        order,
        player1Id,
        player2Id,
        winnerId: byeWinner,
        status: byeWinner ? 'DONE' : player1Id && player2Id ? 'READY' : 'WAIT',
      });
    }
  }
  flowByes(matches);
  return matches;
}

function flowByes(matches: TMatch[]): void {
  for (const match of matches.filter((m) => m.status === 'DONE' && m.winnerId)) {
    placeWinner(matches, match);
  }
}

function placeWinner(matches: TMatch[], match: TMatch): void {
  const next = matches.find((m) => m.round === match.round + 1 && m.order === Math.floor(match.order / 2));
  if (!next || !match.winnerId) return;
  if (match.order % 2 === 0) next.player1Id = match.winnerId;
  else next.player2Id = match.winnerId;
  if (next.player1Id && next.player2Id && !next.winnerId) next.status = 'READY';
}

export function recordWinner(matches: TMatch[], matchId: string, winnerId: string): void {
  const match = matches.find((m) => m.id === matchId);
  if (!match || match.status === 'DONE') return;
  if (winnerId !== match.player1Id && winnerId !== match.player2Id) return;
  match.winnerId = winnerId;
  match.status = 'DONE';
  placeWinner(matches, match);
}

export function awardPoints(db: Db, tournament: Tournament, now = Date.now()): void {
  if (db.scores.some((s) => s.tournamentId === tournament.id)) return;
  const mine = db.matches.filter((m) => m.tournamentId === tournament.id);
  const final = mine.reduce((a, b) => (a.round > b.round ? a : b));
  if (!final.winnerId) return;
  const loser = final.player1Id === final.winnerId ? final.player2Id : final.player1Id;
  const semis = mine.filter((m) => m.round === final.round - 1);
  const semiLosers = semis
    .map((m) => (m.winnerId === m.player1Id ? m.player2Id : m.player1Id))
    .filter((p): p is string => Boolean(p));
  const everyone = new Set(
    mine.flatMap((m) => [m.player1Id, m.player2Id]).filter((p): p is string => Boolean(p)),
  );
  const year = new Date(now).getFullYear();
  for (const playerId of everyone) {
    let points = 5;
    if (playerId === final.winnerId) points = 100;
    else if (playerId === loser) points = 60;
    else if (semiLosers.includes(playerId)) points = 30;
    db.scores.push({
      id: id('sc'),
      playerId,
      venueId: tournament.venueId,
      tournamentId: tournament.id,
      seasonYear: year,
      points,
      createdAt: now,
    });
  }
  tournament.status = 'COMPLETED';
}

export interface SaleInput {
  venueId: string;
  tableId: string;
  playerId: string | null;
  payment: Pay;
  now?: number;
}

export type SaleResult = { ok: true; rewardUnlocked: boolean } | { ok: false; error: string };

/** Un encaissement met à jour la table, la caisse et la fidélité ensemble. */
export function sellTicket(db: Db, input: SaleInput): SaleResult {
  const table = db.tables.find((t) => t.id === input.tableId && t.venueId === input.venueId);
  const venue = db.venues.find((v) => v.id === input.venueId);
  if (!table || !venue) return { ok: false, error: 'Table introuvable.' };
  if (table.status === 'TOURNAMENT') return { ok: false, error: 'Table réservée au tournoi.' };
  if (table.status !== 'FREE') return { ok: false, error: 'Table déjà prise.' };
  const now = input.now ?? Date.now();
  const loyalty = input.playerId ? ensureLoyalty(db, input.venueId, input.playerId) : null;
  if (input.payment === 'LOYALTY') {
    if (!loyalty || loyalty.rewardsAvailable < 1)
      return { ok: false, error: 'Pas de ticket offert sur cette salle.' };
    loyalty.rewardsAvailable -= 1;
    loyalty.rewardsUsed += 1;
  }
  const games = table.dimension === 'NORMAL';
  const expiresAt = games ? null : now + table.unitQuantity * 60_000;
  table.status = 'OCCUPIED';
  table.remainingGames = games ? table.unitQuantity : null;
  table.expiresAt = expiresAt;
  table.playerId = input.playerId;
  table.alerted = false;
  db.txs.push({
    id: id('tx'),
    venueId: input.venueId,
    tableId: table.id,
    playerId: input.playerId,
    type: games ? 'TICKET_GAMES' : 'TICKET_TIME',
    amount: input.payment === 'LOYALTY' ? 0 : table.unitPrice,
    payment: input.payment,
    remainingGames: table.remainingGames,
    expiresAt,
    createdAt: now,
  });
  let rewardUnlocked = false;
  if (loyalty && input.payment !== 'LOYALTY') {
    loyalty.ticketsCount += 1;
    if (loyalty.ticketsCount >= venue.loyaltyThreshold) {
      loyalty.ticketsCount -= venue.loyaltyThreshold;
      loyalty.rewardsAvailable += 1;
      rewardUnlocked = true;
    }
  }
  return { ok: true, rewardUnlocked };
}

export function playFrame(db: Db, tableId: string): void {
  const table = db.tables.find((t) => t.id === tableId);
  if (!table || table.remainingGames == null) return;
  table.remainingGames -= 1;
  if (table.remainingGames <= 0) freeTable(table);
}

export function extendTime(db: Db, tableId: string, payment: Pay, now = Date.now()): SaleResult {
  const table = db.tables.find((t) => t.id === tableId);
  if (!table || table.dimension !== 'TWELVE_FEET' || !table.expiresAt)
    return { ok: false, error: 'Pas un chrono en cours.' };
  const venue = db.venues.find((v) => v.id === table.venueId)!;
  const loyalty = table.playerId ? ensureLoyalty(db, table.venueId, table.playerId) : null;
  if (payment === 'LOYALTY') {
    if (!loyalty || loyalty.rewardsAvailable < 1) return { ok: false, error: 'Pas de ticket offert.' };
    loyalty.rewardsAvailable -= 1;
    loyalty.rewardsUsed += 1;
  }
  table.expiresAt += table.unitQuantity * 60_000;
  table.status = 'OCCUPIED';
  table.alerted = false;
  db.txs.push({
    id: id('tx'),
    venueId: table.venueId,
    tableId: table.id,
    playerId: table.playerId,
    type: 'TICKET_TIME',
    amount: payment === 'LOYALTY' ? 0 : table.unitPrice,
    payment,
    remainingGames: null,
    expiresAt: table.expiresAt,
    createdAt: now,
  });
  let rewardUnlocked = false;
  if (loyalty && payment !== 'LOYALTY') {
    loyalty.ticketsCount += 1;
    if (loyalty.ticketsCount >= venue.loyaltyThreshold) {
      loyalty.ticketsCount -= venue.loyaltyThreshold;
      loyalty.rewardsAvailable += 1;
      rewardUnlocked = true;
    }
  }
  return { ok: true, rewardUnlocked };
}

function freeTable(table: Table): void {
  table.status = 'FREE';
  table.remainingGames = null;
  table.expiresAt = null;
  table.playerId = null;
  table.alerted = false;
}

/** Retourne les tables qui viennent de passer sous les 5 minutes. */
export function tickTables(db: Db, now = Date.now()): Table[] {
  const alerts: Table[] = [];
  for (const table of db.tables) {
    if (!table.expiresAt || table.status === 'FREE' || table.status === 'TOURNAMENT') continue;
    if (table.expiresAt <= now) {
      freeTable(table);
      continue;
    }
    if (table.expiresAt - now <= 5 * 60_000) {
      table.status = 'ENDING_SOON';
      if (!table.alerted) {
        table.alerted = true;
        alerts.push(table);
      }
    }
  }
  return alerts;
}

function ensureLoyalty(db: Db, venueId: string, playerId: string): Loyalty {
  let row = db.loyalty.find((l) => l.venueId === venueId && l.playerId === playerId);
  if (!row) {
    row = { venueId, playerId, ticketsCount: 0, rewardsAvailable: 0, rewardsUsed: 0 };
    db.loyalty.push(row);
  }
  return row;
}

export function openShift(db: Db, venueId: string, now = Date.now()): void {
  if (db.shifts.some((s) => s.venueId === venueId && s.closedAt == null)) return;
  db.shifts.push({
    id: id('sh'),
    venueId,
    openedAt: now,
    closedAt: null,
    expected: 0,
    declared: null,
    notes: '',
  });
}

export function expectedSince(db: Db, venueId: string, from: number): number {
  return db.txs
    .filter((t) => t.venueId === venueId && t.createdAt >= from)
    .reduce((sum, t) => sum + t.amount, 0);
}

export function closeShift(db: Db, venueId: string, declared: number, notes: string, now = Date.now()): void {
  const shift = db.shifts.find((s) => s.venueId === venueId && s.closedAt == null);
  if (!shift) return;
  shift.expected = expectedSince(db, venueId, shift.openedAt);
  shift.declared = declared;
  shift.notes = notes;
  shift.closedAt = now;
  openShift(db, venueId, now);
}

export function rankRows(
  db: Db,
  filter: { venueId?: string; region?: string; year: number },
): { playerId: string; points: number }[] {
  const venueIds = new Set(
    db.venues.filter((v) => (filter.region ? v.region === filter.region : true)).map((v) => v.id),
  );
  const map = new Map<string, number>();
  for (const score of db.scores) {
    if (score.seasonYear !== filter.year) continue;
    if (filter.venueId && score.venueId !== filter.venueId) continue;
    if (filter.region && !venueIds.has(score.venueId)) continue;
    map.set(score.playerId, (map.get(score.playerId) ?? 0) + score.points);
  }
  return [...map.entries()]
    .map(([playerId, points]) => ({ playerId, points }))
    .sort((a, b) => b.points - a.points);
}

function seed(): Db {
  const jo: Player = {
    id: 'p-jo',
    phone: '677000001',
    fullName: 'Jo Eloundou',
    nickname: 'JE',
    city: 'Yaoundé',
    region: 'Centre',
    fecabiLicense: '',
    isVerifiedPro: false,
  };
  const ng: Player = {
    id: 'p-ng',
    phone: '699000002',
    fullName: 'Ngono Paul',
    nickname: 'Ngono P.',
    city: 'Yaoundé',
    region: 'Centre',
    fecabiLicense: 'FEC-2041',
    isVerifiedPro: true,
  };
  const mb: Player = {
    id: 'p-mb',
    phone: '655000003',
    fullName: 'Mbarga Thomas',
    nickname: 'Mbarga T.',
    city: 'Douala',
    region: 'Littoral',
    fecabiLicense: 'FEC-1188',
    isVerifiedPro: true,
  };
  const venues: Venue[] = [
    {
      id: 'v-bastos',
      ownerId: 'owner',
      name: 'Bastos Break Room',
      city: 'Yaoundé',
      region: 'Centre',
      neighborhood: 'Bastos',
      lat: 3.8962,
      lng: 11.5108,
      loyaltyThreshold: 10,
      hours: '14h – minuit',
      coverNote: '4 normales · 1 snooker',
      sample: true,
      liveUrl: 'https://www.facebook.com/essosrackandroll',
      liveOn: false,
      subscriptionPlan: 'salle',
    },
    {
      id: 'v-essos',
      ownerId: 'owner',
      name: 'Essos Rack & Roll',
      city: 'Yaoundé',
      region: 'Centre',
      neighborhood: 'Essos',
      lat: 3.8695,
      lng: 11.5427,
      loyaltyThreshold: 10,
      hours: '12h – 23h',
      coverNote: 'Tournois du vendredi',
      sample: true,
      liveUrl: 'https://www.tiktok.com/@fecabi',
      liveOn: false,
      subscriptionPlan: 'salle',
    },
    {
      id: 'v-akka',
      ownerId: 'owner',
      name: 'Akwa Snooker House',
      city: 'Douala',
      region: 'Littoral',
      neighborhood: 'Akwa',
      lat: 4.0511,
      lng: 9.707,
      loyaltyThreshold: 10,
      hours: '15h – 1h',
      coverNote: '2 tables 12 pieds',
      sample: true,
      liveUrl: '',
      liveOn: false,
      subscriptionPlan: 'essai',
    },
  ];
  const tables: Table[] = [];
  const add = (venueId: string, normal: number, twelve: number) => {
    for (let i = 1; i <= normal; i++) {
      tables.push({
        id: `${venueId}-n${i}`,
        venueId,
        name: `Normal ${i}`,
        dimension: 'NORMAL',
        unitPrice: 1000,
        unitQuantity: 3,
        status: 'FREE',
        remainingGames: null,
        expiresAt: null,
        playerId: null,
        alerted: false,
      });
    }
    for (let i = 1; i <= twelve; i++) {
      tables.push({
        id: `${venueId}-s${i}`,
        venueId,
        name: `12 pieds ${i}`,
        dimension: 'TWELVE_FEET',
        unitPrice: 2000,
        unitQuantity: 30,
        status: 'FREE',
        remainingGames: null,
        expiresAt: null,
        playerId: null,
        alerted: false,
      });
    }
  };
  add('v-bastos', 4, 1);
  add('v-essos', 6, 0);
  add('v-akka', 2, 2);
  const db: Db = {
    players: [jo, ng, mb],
    venues,
    tables,
    txs: [],
    loyalty: [
      { venueId: 'v-bastos', playerId: 'p-jo', ticketsCount: 9, rewardsAvailable: 0, rewardsUsed: 0 },
      { venueId: 'v-bastos', playerId: 'p-ng', ticketsCount: 2, rewardsAvailable: 1, rewardsUsed: 0 },
    ],
    shifts: [],
    tournaments: [],
    matches: [],
    scores: [
      {
        id: 'sc1',
        playerId: 'p-mb',
        venueId: 'v-essos',
        tournamentId: 'past',
        seasonYear: 2026,
        points: 100,
        createdAt: Date.now(),
      },
      {
        id: 'sc2',
        playerId: 'p-ng',
        venueId: 'v-bastos',
        tournamentId: 'past',
        seasonYear: 2026,
        points: 60,
        createdAt: Date.now(),
      },
      {
        id: 'sc3',
        playerId: 'p-jo',
        venueId: 'v-bastos',
        tournamentId: 'past',
        seasonYear: 2026,
        points: 5,
        createdAt: Date.now(),
      },
    ],
    news: [
      {
        id: 'n1',
        title: 'Calendrier fédéral',
        summary: 'Les communiqués et le calendrier des compétitions sont publiés sur le site de la FECABI.',
        externalUrl: 'https://fecabi.org',
        tag: 'FECABI',
        publishedAt: '2026-11-01',
      },
      {
        id: 'n2',
        title: 'Essos Open — inscriptions',
        summary: 'Élimination directe, vendredi 20h. 16 joueurs. Licence fédérale recommandée.',
        externalUrl: 'https://fecabi.org',
        tag: 'TOURNOI',
        publishedAt: '2026-11-12',
      },
    ],
    waitlist: [],
    accounts: [],
    session: { playerId: null, adminVenueId: 'v-bastos' },
  };
  openShift(db, 'v-bastos', Date.now() - 3_600_000);
  db.tournaments.push({
    id: 't-bastos',
    venueId: 'v-bastos',
    title: 'Soirée Bastos',
    status: 'ONGOING',
    liveUrl: '',
    startDate: '2026-11-20',
  });
  db.matches.push(...buildBracket('t-bastos', [jo.id, ng.id, mb.id], () => 0.42));
  return db;
}

/** Only https pages on fecabi.org. Anything else is dropped. */
export function fecabiHttps(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'fecabi.org' && url.hostname !== 'www.fecabi.org') return null;
    if (url.username || url.password || url.port) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function plainText(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function rendered(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'rendered' in value)
    return String((value as { rendered: unknown }).rendered ?? '');
  return '';
}

/** WordPress REST shape used by many federation sites. HTML is stripped to text. */
export function fecabiPostsFromWp(payload: unknown): NewsPost[] {
  if (!Array.isArray(payload)) return [];
  const posts: NewsPost[] = [];
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const link = fecabiHttps(row.link);
    const title = plainText(rendered(row.title)).slice(0, 140);
    if (!link || !title) continue;
    const summary = plainText(rendered(row.excerpt)).slice(0, 280);
    posts.push({
      id: `fecabi-${String(row.id ?? title).slice(0, 24)}`,
      title,
      summary: summary || 'Article publié sur fecabi.org.',
      externalUrl: link,
      tag: 'FECABI',
      publishedAt: String(row.date ?? '').slice(0, 10),
    });
  }
  return posts.slice(0, 8);
}

const FECABI_DOWN =
  'Les derniers articles sont sur fecabi.org. Les annonces ci-dessous sont celles déjà enregistrées. Le bouton ouvre le site.';

/** Same-origin news route. The server, not the browser, reads fecabi.org. */
export function fecabiPostsFromApi(payload: unknown): NewsPost[] {
  if (!payload || typeof payload !== 'object' || !('posts' in payload)) return [];
  const list = (payload as { posts: unknown }).posts;
  if (!Array.isArray(list)) return [];
  const posts: NewsPost[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const externalUrl = fecabiHttps(row.externalUrl);
    const title = plainText(typeof row.title === 'string' ? row.title : '').slice(0, 140);
    if (!externalUrl || !title) continue;
    const summary = plainText(typeof row.summary === 'string' ? row.summary : '').slice(0, 280);
    const day = typeof row.publishedAt === 'string' ? row.publishedAt.slice(0, 10) : '';
    const rawId = typeof row.id === 'string' ? row.id : title;
    posts.push({
      id: `fecabi-${
        rawId
          .replace(/^fecabi-/, '')
          .replace(/[^\w-]/g, '')
          .slice(0, 24) || 'post'
      }`,
      title,
      summary: summary || 'Article publié sur fecabi.org.',
      externalUrl,
      tag: 'FECABI',
      publishedAt: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '',
    });
  }
  return posts.slice(0, 8);
}

function apiMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('message' in payload)) return null;
  const value = (payload as { message: unknown }).message;
  if (typeof value !== 'string') return null;
  const text = plainText(value).slice(0, 240);
  return text || null;
}

/**
 * Asks our own news route (edge gateway, or the Vite dev route that calls the same reader).
 * A failure leaves the caller on the stored announcements.
 */
export async function refreshFecabiNews(): Promise<{ posts: NewsPost[] | null; message: string }> {
  try {
    const res = await fetch(apiUrl('/v1/public/fecabi/news'), { signal: AbortSignal.timeout(26_000) });
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    const posts = fecabiPostsFromApi(payload);
    if (res.ok && posts.length) return { posts, message: '' };
    return { posts: null, message: apiMessage(payload) ?? FECABI_DOWN };
  } catch {
    return { posts: null, message: FECABI_DOWN };
  }
}

/**
 * Le lien enregistré est la destination. Les joueurs ne voient « Live en cours »
 * que si le gérant a passé la salle en direct et que l’URL est un flux autorisé.
 * Un champ absent (ancienne sauvegarde) compte comme éteint.
 */
export function venueOnAir(venue: {
  liveUrl?: string | null;
  liveOn?: boolean | null;
}): StreamProvider | null {
  if (venue.liveOn !== true) return null;
  return streamProvider(typeof venue.liveUrl === 'string' ? venue.liveUrl : '');
}

/** Ancien identifiant de compte local. Il n’ouvre plus de session. */
export const SESSION_KEY = 'cuesync.session';

export type AuthError = 'phone' | 'short' | 'taken' | 'password' | 'venue';

export function authMessage(error: AuthError): string {
  if (error === 'phone') return 'Numéro camerounais à 9 chiffres, commençant par 6.';
  if (error === 'short') return 'Mot de passe trop court (8 caractères minimum).';
  if (error === 'taken') return 'Ce numéro a déjà un compte. Connectez-vous.';
  if (error === 'venue') return 'Aucune salle enregistrée.';
  return 'Téléphone ou mot de passe incorrect.';
}

export function credentialIssue(phone: string, password: string): 'phone' | 'short' | null {
  if (!/^6\d{8}$/.test(phone)) return 'phone';
  if (password.length < 8) return 'short';
  return null;
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s.-]/g, '');
}

/** Salle du compte, jamais une salle d’exemple. */
export function accountVenue(db: Db, account: Account | null): Venue | undefined {
  if (!account?.venueId) return undefined;
  return db.venues.find((venue) => venue.id === account.venueId && venue.sample !== true);
}

export function accountTitle(db: Db, account: Account): string {
  const player = db.players.find((item) => item.id === account.playerId);
  const name = player?.nickname.trim() || player?.fullName.trim();
  if (name && name !== account.phone) return name;
  return account.phone;
}

/** Le cahier local ne rouvre pas un compte. Les articles FECABI déjà lus sont gardés. */
export function loadDb(): Db {
  const db = seed();
  db.accounts = [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return db;
    const parsed = JSON.parse(raw) as Db;
    if (Array.isArray(parsed.news) && parsed.news.length) db.news = parsed.news;
  } catch {
    /* le jeu d’exemple suffit */
  }
  return db;
}

export function saveDb(db: Db): void {
  const snapshot: Db = { ...db, accounts: [] };
  localStorage.setItem(KEY, JSON.stringify(snapshot));
}

export interface PublicHall {
  venue: Venue;
  tables: Table[];
}

/** Remplace les salles du serveur. Les trois exemples restent. */
export function applyPublicHalls(db: Db, halls: PublicHall[], keepVenueId?: string | null): void {
  const samples = db.venues.filter((venue) => venue.sample === true);
  const sampleIds = new Set(samples.map((venue) => venue.id));
  const incoming = halls.filter((hall) => hall.venue.sample !== true && !sampleIds.has(hall.venue.id));
  for (const hall of incoming) {
    hall.venue.sample = false;
    hall.venue.liveOn = hall.venue.liveOn === true;
    noteSampleHall(hall.venue);
  }
  const incomingIds = new Set(incoming.map((hall) => hall.venue.id));
  const kept =
    keepVenueId && !incomingIds.has(keepVenueId)
      ? db.venues.filter((venue) => venue.id === keepVenueId && venue.sample !== true)
      : [];
  const keptIds = new Set(kept.map((venue) => venue.id));
  db.venues = [...samples, ...kept, ...incoming.map((hall) => hall.venue)];
  db.tables = [
    ...db.tables.filter((table) => sampleIds.has(table.venueId) || keptIds.has(table.venueId)),
    ...incoming.flatMap((hall) => hall.tables),
  ];
}

export interface HallBook {
  venue: Venue;
  tables: Table[];
  txs: Tx[];
  loyalty: Loyalty[];
  shifts: Shift[];
  tournaments: Tournament[];
  matches: TMatch[];
  scores: Score[];
  players: Player[];
}

export function replaceHallBook(db: Db, book: HallBook): void {
  const id = book.venue.id;
  book.venue.sample = false;
  book.venue.liveOn = book.venue.liveOn === true;
  noteSampleHall(book.venue);
  const oldIds = new Set(db.tournaments.filter((item) => item.venueId === id).map((item) => item.id));
  db.venues = [...db.venues.filter((venue) => venue.id !== id), book.venue];
  db.tables = [...db.tables.filter((table) => table.venueId !== id), ...book.tables];
  db.txs = [...db.txs.filter((tx) => tx.venueId !== id), ...book.txs];
  db.loyalty = [...db.loyalty.filter((row) => row.venueId !== id), ...book.loyalty];
  db.shifts = [...db.shifts.filter((shift) => shift.venueId !== id), ...book.shifts];
  db.tournaments = [...db.tournaments.filter((item) => item.venueId !== id), ...book.tournaments];
  db.matches = [...db.matches.filter((match) => !oldIds.has(match.tournamentId)), ...book.matches];
  db.scores = [...db.scores.filter((score) => score.venueId !== id), ...book.scores];
  for (const player of book.players) upsertPlayer(db, player);
  db.session.adminVenueId = id;
}

export function upsertPlayer(db: Db, player: Player): void {
  player.isVerifiedPro = false;
  const index = db.players.findIndex((item) => item.id === player.id);
  if (index >= 0) {
    const previous = db.players[index]!;
    if (previous.phone && !player.phone) player.phone = previous.phone;
    db.players[index] = player;
  } else {
    db.players.push(player);
  }
}

export interface MeView {
  account: Account;
  player: Player;
  loyalty: Loyalty[];
  activeTables: Table[];
  relatedVenues: Venue[];
  cahier: HallBook | null;
}

export function applyMe(db: Db, me: MeView): void {
  upsertPlayer(db, me.player);
  for (const venue of me.relatedVenues) {
    if (venue.sample === true) continue;
    venue.sample = false;
    venue.liveOn = venue.liveOn === true;
    if (!db.venues.some((item) => item.id === venue.id)) db.venues.push(venue);
  }
  db.loyalty = [...db.loyalty.filter((row) => row.playerId !== me.account.playerId), ...me.loyalty];
  if (me.cahier) replaceHallBook(db, me.cahier);
  else {
    for (const table of me.activeTables) {
      const index = db.tables.findIndex((item) => item.id === table.id);
      if (index >= 0) db.tables[index] = table;
      else db.tables.push(table);
    }
  }
  if (me.account.venueId) db.session.adminVenueId = me.account.venueId;
}

export function createVenueTables(venueId: string, normal: number, twelve: number): Table[] {
  const tables: Table[] = [];
  for (let i = 1; i <= normal; i++) {
    tables.push({
      id: id('tn'),
      venueId,
      name: `Normal ${i}`,
      dimension: 'NORMAL',
      unitPrice: 1000,
      unitQuantity: 3,
      status: 'FREE',
      remainingGames: null,
      expiresAt: null,
      playerId: null,
      alerted: false,
    });
  }
  for (let i = 1; i <= twelve; i++) {
    tables.push({
      id: id('ts'),
      venueId,
      name: `12 pieds ${i}`,
      dimension: 'TWELVE_FEET',
      unitPrice: 2000,
      unitQuantity: 30,
      status: 'FREE',
      remainingGames: null,
      expiresAt: null,
      playerId: null,
      alerted: false,
    });
  }
  return tables;
}

export function playerName(db: Db, playerId: string | null): string {
  if (!playerId) return 'Comptoir';
  const p = db.players.find((x) => x.id === playerId);
  return p?.nickname || p?.fullName || 'Joueur';
}

export function totals(
  db: Db,
  venueId: string,
  from: number,
): { normal: number; twelve: number; fees: number; byPay: Record<Pay, number> } {
  const byPay: Record<Pay, number> = { CASH: 0, ORANGE: 0, MTN: 0, LOYALTY: 0 };
  let normal = 0;
  let twelve = 0;
  let fees = 0;
  for (const tx of db.txs) {
    if (tx.venueId !== venueId || tx.createdAt < from) continue;
    byPay[tx.payment] += tx.amount;
    if (tx.type === 'TICKET_GAMES') normal += tx.amount;
    else if (tx.type === 'TICKET_TIME') twelve += tx.amount;
    else fees += tx.amount;
  }
  return { normal, twelve, fees, byPay };
}
import { apiUrl } from './api-url';
