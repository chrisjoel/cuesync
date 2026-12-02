import { randomBytes, randomUUID } from 'node:crypto';

export const YAOUNDE = { lat: 3.8667, lng: 11.5167 };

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
  isVerifiedPro: false;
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
  geoFallback: boolean;
  loyaltyThreshold: number;
  hours: string;
  coverNote: string;
  address?: string;
  phone?: string;
  sample?: boolean;
  liveUrl: string;
  liveOn: boolean;
  subscriptionPlan: 'salle';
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
  publicId: string;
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

export interface Book {
  players: Player[];
  venues: Venue[];
  tables: Table[];
  txs: Tx[];
  loyalty: Loyalty[];
  shifts: Shift[];
  tournaments: Tournament[];
  matches: TMatch[];
  scores: Score[];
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

const empty = (): Book => ({
  players: [],
  venues: [],
  tables: [],
  txs: [],
  loyalty: [],
  shifts: [],
  tournaments: [],
  matches: [],
  scores: [],
});

export function emptyBook(): Book {
  return empty();
}

function nid(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

export function publicCode(): string {
  for (;;) {
    const code = randomBytes(9).toString('base64url');
    if (!/^6\d{8}$/.test(code)) return code;
  }
}

function freeTable(table: Table): void {
  table.status = 'FREE';
  table.remainingGames = null;
  table.expiresAt = null;
  table.playerId = null;
  table.alerted = false;
}

/** Frees tables whose stored end time has passed. Counts stay the hall's records, not a sensor. */
export function settleTables(book: Book, now = Date.now()): void {
  for (const table of book.tables) {
    if (!table.expiresAt || table.status === 'FREE' || table.status === 'TOURNAMENT') continue;
    if (table.expiresAt <= now) {
      freeTable(table);
      continue;
    }
    if (table.expiresAt - now <= 5 * 60_000) table.status = 'ENDING_SOON';
  }
}

function loyaltyRow(book: Book, venueId: string, playerId: string): Loyalty {
  let row = book.loyalty.find((item) => item.venueId === venueId && item.playerId === playerId);
  if (!row) {
    row = { venueId, playerId, ticketsCount: 0, rewardsAvailable: 0, rewardsUsed: 0 };
    book.loyalty.push(row);
  }
  return row;
}

function stamp(venue: Venue, row: Loyalty): boolean {
  row.ticketsCount += 1;
  if (row.ticketsCount < venue.loyaltyThreshold) return false;
  row.ticketsCount -= venue.loyaltyThreshold;
  row.rewardsAvailable += 1;
  return true;
}

export type Op = { ok: true; rewardUnlocked?: boolean } | { ok: false; message: string };

export function sell(
  book: Book,
  input: { venueId: string; tableId: string; playerId: string | null; payment: Pay; now?: number },
): Op {
  const table = book.tables.find((item) => item.id === input.tableId && item.venueId === input.venueId);
  const venue = book.venues.find((item) => item.id === input.venueId);
  if (!table || !venue) return { ok: false, message: 'Table introuvable.' };
  if (table.status === 'TOURNAMENT') return { ok: false, message: 'Table réservée au tournoi.' };
  if (table.status !== 'FREE') return { ok: false, message: 'Table déjà prise.' };
  const now = input.now ?? Date.now();
  const row = input.playerId ? loyaltyRow(book, input.venueId, input.playerId) : null;
  if (input.payment === 'LOYALTY') {
    if (!row || row.rewardsAvailable < 1)
      return { ok: false, message: 'Pas de ticket offert sur cette salle.' };
    row.rewardsAvailable -= 1;
    row.rewardsUsed += 1;
  }
  const games = table.dimension === 'NORMAL';
  const expiresAt = games ? null : now + table.unitQuantity * 60_000;
  table.status = 'OCCUPIED';
  table.remainingGames = games ? table.unitQuantity : null;
  table.expiresAt = expiresAt;
  table.playerId = input.playerId;
  table.alerted = false;
  book.txs.push({
    id: nid('tx'),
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
  const rewardUnlocked = Boolean(row && input.payment !== 'LOYALTY' && stamp(venue, row));
  return { ok: true, rewardUnlocked };
}

export function playFrame(book: Book, venueId: string, tableId: string): Op {
  const table = book.tables.find((item) => item.id === tableId && item.venueId === venueId);
  if (!table || table.remainingGames == null)
    return { ok: false, message: 'Pas de partie en cours sur cette table.' };
  table.remainingGames -= 1;
  if (table.remainingGames <= 0) freeTable(table);
  return { ok: true };
}

export function extendTime(book: Book, venueId: string, tableId: string, payment: Pay, now = Date.now()): Op {
  const table = book.tables.find((item) => item.id === tableId && item.venueId === venueId);
  if (!table || table.dimension !== 'TWELVE_FEET' || !table.expiresAt) {
    return { ok: false, message: 'Pas un chrono en cours.' };
  }
  const venue = book.venues.find((item) => item.id === venueId);
  if (!venue) return { ok: false, message: 'Salle introuvable.' };
  const row = table.playerId ? loyaltyRow(book, venueId, table.playerId) : null;
  if (payment === 'LOYALTY') {
    if (!row || row.rewardsAvailable < 1) return { ok: false, message: 'Pas de ticket offert.' };
    row.rewardsAvailable -= 1;
    row.rewardsUsed += 1;
  }
  table.expiresAt += table.unitQuantity * 60_000;
  table.status = 'OCCUPIED';
  table.alerted = false;
  book.txs.push({
    id: nid('tx'),
    venueId,
    tableId: table.id,
    playerId: table.playerId,
    type: 'TICKET_TIME',
    amount: payment === 'LOYALTY' ? 0 : table.unitPrice,
    payment,
    remainingGames: null,
    expiresAt: table.expiresAt,
    createdAt: now,
  });
  const rewardUnlocked = Boolean(row && payment !== 'LOYALTY' && stamp(venue, row));
  return { ok: true, rewardUnlocked };
}

export function openShift(book: Book, venueId: string, now = Date.now()): void {
  if (book.shifts.some((item) => item.venueId === venueId && item.closedAt == null)) return;
  book.shifts.push({
    id: nid('sh'),
    venueId,
    openedAt: now,
    closedAt: null,
    expected: 0,
    declared: null,
    notes: '',
  });
}

export function closeShift(
  book: Book,
  venueId: string,
  declared: number,
  notes: string,
  now = Date.now(),
): Op {
  const shift = book.shifts.find((item) => item.venueId === venueId && item.closedAt == null);
  if (!shift) return { ok: false, message: 'Aucun service ouvert.' };
  shift.expected = book.txs
    .filter((item) => item.venueId === venueId && item.createdAt >= shift.openedAt)
    .reduce((sum, item) => sum + item.amount, 0);
  shift.declared = declared;
  shift.notes = notes;
  shift.closedAt = now;
  openShift(book, venueId, now);
  return { ok: true };
}

function nextPow2(n: number): number {
  return Math.min(64, Math.max(4, 2 ** Math.ceil(Math.log2(Math.max(n, 2)))));
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const swap = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = swap;
  }
  return copy;
}

function placeWinner(matches: TMatch[], match: TMatch): void {
  const next = matches.find(
    (item) => item.round === match.round + 1 && item.order === Math.floor(match.order / 2),
  );
  if (!next || !match.winnerId) return;
  if (match.order % 2 === 0) next.player1Id = match.winnerId;
  else next.player2Id = match.winnerId;
  if (next.player1Id && next.player2Id && !next.winnerId) next.status = 'READY';
}

export function buildBracket(tournamentId: string, playerIds: string[]): TMatch[] {
  const seeded = shuffle(playerIds.filter(Boolean));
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
        id: nid('m'),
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
  for (const match of matches.filter((item) => item.status === 'DONE' && item.winnerId))
    placeWinner(matches, match);
  return matches;
}

export function recordWinner(matches: TMatch[], matchId: string, winnerId: string): boolean {
  const match = matches.find((item) => item.id === matchId);
  if (!match || match.status === 'DONE') return false;
  if (winnerId !== match.player1Id && winnerId !== match.player2Id) return false;
  match.winnerId = winnerId;
  match.status = 'DONE';
  placeWinner(matches, match);
  return true;
}

export function awardPoints(book: Book, tournament: Tournament, now = Date.now()): void {
  if (book.scores.some((item) => item.tournamentId === tournament.id)) return;
  const mine = book.matches.filter((item) => item.tournamentId === tournament.id);
  const final = mine.reduce((a, b) => (a.round > b.round ? a : b));
  if (!final.winnerId) return;
  const loser = final.player1Id === final.winnerId ? final.player2Id : final.player1Id;
  const semis = mine.filter((item) => item.round === final.round - 1);
  const semiLosers = semis
    .map((item) => (item.winnerId === item.player1Id ? item.player2Id : item.player1Id))
    .filter((id): id is string => Boolean(id));
  const everyone = new Set(
    mine.flatMap((item) => [item.player1Id, item.player2Id]).filter((id): id is string => Boolean(id)),
  );
  const year = new Date(now).getFullYear();
  for (const playerId of everyone) {
    let points = 5;
    if (playerId === final.winnerId) points = 100;
    else if (playerId === loser) points = 60;
    else if (semiLosers.includes(playerId)) points = 30;
    book.scores.push({
      id: nid('sc'),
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

export function drawBoard(book: Book, venue: Venue, names: string[], now = Date.now()): Op {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim().slice(0, 40);
    if (!name) continue;
    const key = name.toLocaleLowerCase('fr');
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(name);
  }
  if (picked.length < 2 || picked.length > 64) {
    return { ok: false, message: 'Entrez entre 2 et 64 noms.' };
  }
  const ids = picked.map((name) => {
    const key = name.toLocaleLowerCase('fr');
    const existing = book.players.find(
      (item) => item.phone === '' && item.nickname.toLocaleLowerCase('fr') === key,
    );
    if (existing) return existing.id;
    const player: Player = {
      id: nid('p'),
      phone: '',
      fullName: name,
      nickname: name,
      city: venue.city,
      region: venue.region,
      fecabiLicense: '',
      isVerifiedPro: false,
    };
    book.players.push(player);
    return player.id;
  });
  const ongoing = book.tournaments.find((item) => item.venueId === venue.id && item.status !== 'COMPLETED');
  const day = new Date(now);
  const startDate = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const board: Tournament = ongoing ?? {
    id: nid('t'),
    venueId: venue.id,
    title: `Tableau du ${day.toLocaleDateString('fr-FR')}`,
    status: 'ONGOING',
    liveUrl: '',
    startDate,
    publicId: publicCode(),
  };
  if (ongoing) {
    book.matches = book.matches.filter((item) => item.tournamentId !== ongoing.id);
    ongoing.status = 'ONGOING';
    ongoing.startDate = startDate;
    if (!ongoing.publicId) ongoing.publicId = publicCode();
  } else {
    book.tournaments.push(board);
  }
  book.matches.push(...buildBracket(board.id, ids));
  return { ok: true };
}

export function winMatch(
  book: Book,
  venueId: string,
  matchId: string,
  winnerId: string,
  now = Date.now(),
): Op {
  const match = book.matches.find((item) => item.id === matchId);
  if (!match) return { ok: false, message: 'Match introuvable.' };
  const tournament = book.tournaments.find(
    (item) => item.id === match.tournamentId && item.venueId === venueId,
  );
  if (!tournament || tournament.status === 'COMPLETED') return { ok: false, message: 'Tableau terminé.' };
  if (!recordWinner(book.matches, matchId, winnerId))
    return { ok: false, message: 'Ce vainqueur ne joue pas ce match.' };
  const mine = book.matches.filter((item) => item.tournamentId === tournament.id);
  const final = mine.reduce((a, b) => (a.round > b.round ? a : b));
  if (final.status === 'DONE' && final.winnerId) awardPoints(book, tournament, now);
  return { ok: true };
}

function cover(normal: number, twelve: number): string {
  return `${normal} ${normal === 1 ? 'normale' : 'normales'} · ${twelve} ${twelve === 1 ? 'table 12 pieds' : 'tables 12 pieds'}`;
}

function makeTable(
  venueId: string,
  dimension: Dimension,
  index: number,
  price: number,
  quantity: number,
): Table {
  return {
    id: nid(dimension === 'NORMAL' ? 'tn' : 'ts'),
    venueId,
    name: dimension === 'NORMAL' ? `Normal ${index}` : `12 pieds ${index}`,
    dimension,
    unitPrice: price,
    unitQuantity: quantity,
    status: 'FREE',
    remainingGames: null,
    expiresAt: null,
    playerId: null,
    alerted: false,
  };
}

export interface TablePlan {
  normalCount: number;
  twelveCount: number;
  normalPrice: number;
  twelvePrice: number;
  normalGames: number;
  twelveMinutes: number;
}

export function resizeTables(book: Book, venueId: string, plan: TablePlan): Op {
  if (plan.normalCount + plan.twelveCount < 1) return { ok: false, message: 'Ajoutez au moins une table.' };
  const groups = [
    { dimension: 'NORMAL' as const, count: plan.normalCount },
    { dimension: 'TWELVE_FEET' as const, count: plan.twelveCount },
  ];
  for (const group of groups) {
    const mine = book.tables.filter((item) => item.venueId === venueId && item.dimension === group.dimension);
    const extra = mine.length - group.count;
    if (extra > 0 && mine.filter((item) => item.status === 'FREE').length < extra) {
      return { ok: false, message: 'Des tables occupées empêchent de réduire le nombre.' };
    }
  }
  const apply = (dimension: Dimension, count: number, price: number, quantity: number): void => {
    const mine = book.tables.filter((item) => item.venueId === venueId && item.dimension === dimension);
    for (const table of mine) {
      table.unitPrice = price;
      table.unitQuantity = quantity;
    }
    if (count > mine.length) {
      for (let n = mine.length + 1; n <= count; n++)
        book.tables.push(makeTable(venueId, dimension, n, price, quantity));
      return;
    }
    const extra = mine.length - count;
    const free = mine.filter((item) => item.status === 'FREE');
    const drop = new Set(free.slice(free.length - extra).map((item) => item.id));
    book.tables = book.tables.filter((item) => !drop.has(item.id));
  };
  apply('NORMAL', plan.normalCount, plan.normalPrice, plan.normalGames);
  apply('TWELVE_FEET', plan.twelveCount, plan.twelvePrice, plan.twelveMinutes);
  return { ok: true };
}

export function createVenue(
  book: Book,
  ownerId: string,
  input: {
    name: string;
    city: string;
    region: string;
    neighborhood: string;
    hours: string;
    address?: string;
    phone?: string;
    lat?: number;
    lng?: number;
    plan: TablePlan;
  },
): { ok: true; venue: Venue } | { ok: false; message: string } {
  const sized = resizeTables(book, 'pending', input.plan);
  if (!sized.ok) return sized;
  const geo = input.lat != null && input.lng != null;
  const venue: Venue = {
    id: nid('v'),
    ownerId,
    name: input.name,
    city: input.city,
    region: input.region,
    neighborhood: input.neighborhood,
    lat: geo ? input.lat! : YAOUNDE.lat,
    lng: geo ? input.lng! : YAOUNDE.lng,
    geoFallback: !geo,
    loyaltyThreshold: 10,
    hours: input.hours,
    coverNote: cover(input.plan.normalCount, input.plan.twelveCount),
    liveUrl: '',
    liveOn: false,
    subscriptionPlan: 'salle',
    ...(input.address ? { address: input.address } : {}),
    ...(input.phone ? { phone: input.phone } : {}),
  };
  for (const table of book.tables.filter((item) => item.venueId === 'pending')) table.venueId = venue.id;
  book.venues.push(venue);
  return { ok: true, venue };
}

export function refreshCover(book: Book, venue: Venue): void {
  const tables = book.tables.filter((item) => item.venueId === venue.id);
  const normal = tables.filter((item) => item.dimension === 'NORMAL').length;
  const twelve = tables.filter((item) => item.dimension === 'TWELVE_FEET').length;
  venue.coverNote = cover(normal, twelve);
}

export function hallView(book: Book, venueId: string, ownerPlayerId: string | null): HallBook | null {
  const venue = book.venues.find((item) => item.id === venueId);
  if (!venue) return null;
  const tournaments = book.tournaments.filter((item) => item.venueId === venueId);
  const ids = new Set(tournaments.map((item) => item.id));
  const matches = book.matches.filter((item) => ids.has(item.tournamentId));
  const playerIds = new Set<string>();
  if (ownerPlayerId) playerIds.add(ownerPlayerId);
  for (const row of book.loyalty) if (row.venueId === venueId) playerIds.add(row.playerId);
  for (const table of book.tables)
    if (table.venueId === venueId && table.playerId) playerIds.add(table.playerId);
  for (const match of matches) {
    if (match.player1Id) playerIds.add(match.player1Id);
    if (match.player2Id) playerIds.add(match.player2Id);
  }
  for (const score of book.scores) if (score.venueId === venueId) playerIds.add(score.playerId);
  return {
    venue,
    tables: book.tables.filter((item) => item.venueId === venueId),
    txs: book.txs.filter((item) => item.venueId === venueId),
    loyalty: book.loyalty.filter((item) => item.venueId === venueId),
    shifts: book.shifts.filter((item) => item.venueId === venueId),
    tournaments,
    matches,
    scores: book.scores.filter((item) => item.venueId === venueId),
    players: book.players
      .filter((item) => playerIds.has(item.id))
      .map((item) => ({ ...item, isVerifiedPro: false as const })),
  };
}

export function publicHalls(book: Book): { venue: Venue; tables: Table[] }[] {
  return book.venues
    .filter((venue) => venue.sample !== true)
    .map((venue) => ({
      venue: { ...venue, sample: false },
      tables: book.tables
        .filter((table) => table.venueId === venue.id)
        .map((table) => ({ ...table, playerId: null })),
    }));
}

export interface PublicBoard {
  venueId: string;
  venueName: string;
  unofficial: true;
  tournament: Tournament;
  matches: TMatch[];
  players: { id: string; nickname: string }[];
  scores: { playerId: string; points: number; seasonYear: number }[];
}

export function publicBoard(book: Book, code: string, year = new Date().getFullYear()): PublicBoard | null {
  const tournament = book.tournaments.find((item) => item.publicId === code);
  if (!tournament) return null;
  const venue = book.venues.find((item) => item.id === tournament.venueId);
  if (!venue) return null;
  const matches = book.matches.filter((item) => item.tournamentId === tournament.id);
  const ids = new Set<string>();
  for (const match of matches) {
    if (match.player1Id) ids.add(match.player1Id);
    if (match.player2Id) ids.add(match.player2Id);
  }
  const scores = book.scores.filter((item) => item.venueId === venue.id && item.seasonYear === year);
  for (const score of scores) ids.add(score.playerId);
  return {
    venueId: venue.id,
    venueName: venue.name,
    unofficial: true,
    tournament,
    matches,
    players: book.players
      .filter((item) => ids.has(item.id))
      .map((item) => ({ id: item.id, nickname: item.nickname || item.fullName })),
    scores: scores.map((item) => ({
      playerId: item.playerId,
      points: item.points,
      seasonYear: item.seasonYear,
    })),
  };
}
