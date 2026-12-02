/**
 * Shared contracts between the PWA, the edge and the services.
 * One zod schema = one runtime validator AND one TypeScript type (z.infer).
 */
import { z } from 'zod';

// ---- Offline sync protocol -------------------------------------------------

export const OUTBOX_TYPES = ['queue.checkin', 'ticket.redeem', 'match.log', 'score.submit'] as const;
export type OutboxType = (typeof OUTBOX_TYPES)[number];

export const QueueCheckinPayload = z.object({
  venueId: z.string().min(1),
  ticketId: z.string().min(1),
});

export const TicketRedeemPayload = z.object({
  ticketId: z.string().min(1),
  frames: z.number().int().positive().max(50),
});

export const MatchLogPayload = z.object({
  venueId: z.string().min(1),
  playerAId: z.string().min(1),
  playerBId: z.string().min(1),
  winnerId: z.string().min(1),
});

/** Games / activities a score can be submitted for. */
export const GAMES = ['8-ball', '9-ball', '10-ball', 'straight-pool', 'snooker', 'carom'] as const;
export type Game = (typeof GAMES)[number];
/** Anti-abuse: no single submission may exceed this (a venue-verified flow would replace self-reporting). */
export const MAX_SCORE_PER_SUBMISSION = 500;

export const ScoreSubmitPayload = z.object({
  game: z.enum(GAMES),
  score: z.number().int().positive().max(MAX_SCORE_PER_SUBMISSION),
});

export const PAYLOAD_SCHEMAS = {
  'queue.checkin': QueueCheckinPayload,
  'ticket.redeem': TicketRedeemPayload,
  'match.log': MatchLogPayload,
  'score.submit': ScoreSubmitPayload,
} as const satisfies Record<OutboxType, z.ZodTypeAny>;

/** One mutation made offline. `id` is generated on the device and is the idempotency key. */
export const SyncItem = z.object({
  id: z.string().uuid(),
  type: z.enum(OUTBOX_TYPES),
  payload: z.unknown(),
  clientTs: z.number().int().nonnegative(),
});
export type SyncItem = z.infer<typeof SyncItem>;

export const SyncBatchRequest = z.object({
  items: z.array(SyncItem).min(1).max(100),
});
export type SyncBatchRequest = z.infer<typeof SyncBatchRequest>;

export const SyncResult = z.object({
  id: z.string().uuid(),
  /** applied = done now, duplicate = already done earlier (safe to delete locally), rejected = refused for good */
  status: z.enum(['applied', 'duplicate', 'rejected']),
  reason: z.string().optional(),
});
export type SyncResult = z.infer<typeof SyncResult>;

export const SyncBatchResponse = z.object({ results: z.array(SyncResult) });
export type SyncBatchResponse = z.infer<typeof SyncBatchResponse>;

// ---- Auth ------------------------------------------------------------------

export const ROLES = ['player', 'venue_staff', 'venue_admin', 'organizer', 'platform_admin'] as const;
export type Role = (typeof ROLES)[number];

// ---- Ranking ---------------------------------------------------------------

export const EloComputeRequest = z.object({
  a: z.object({ rating: z.number().min(0).max(4000), games: z.number().int().min(0) }),
  b: z.object({ rating: z.number().min(0).max(4000), games: z.number().int().min(0) }),
  winner: z.enum(['a', 'b']),
});
export type EloComputeRequest = z.infer<typeof EloComputeRequest>;

// ---- Leaderboard API shapes ---------------------------------------------------

export const PERIODS = ['day', 'week', 'month', 'all'] as const;
export type Period = (typeof PERIODS)[number];

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  username: string;
  score: number;
}
export interface LeaderboardResponse {
  game: 'all' | Game;
  period: Period;
  /** inclusive UTC dates (YYYY-MM-DD); null for the all-time board */
  from: string | null;
  to: string | null;
  total: number;
  entries: LeaderboardEntry[];
}
export interface MyRankResponse {
  game: 'all' | Game;
  period: Period;
  rank: number | null;
  score: number;
  total: number;
  /** share of players you are ahead of, 0-100 (null when unranked) */
  percentile: number | null;
  /** the entries just above and below you, including you */
  neighbors: LeaderboardEntry[];
}
export interface ScoreHistoryItem {
  id: string;
  game: Game;
  score: number;
  at: number;
}
export interface TopPlayersReport {
  game: 'all' | Game;
  from: string;
  to: string;
  generatedAt: string;
  totalPlayers: number;
  players: LeaderboardEntry[];
}

// ---- Tickets -----------------------------------------------------------------

export const TICKET_KINDS = ['time', 'frames'] as const;
export const BuyTicketRequest = z.discriminatedUnion('kind', [
  z.object({
    venueId: z.string().min(1),
    kind: z.literal('time'),
    amount: z.number().int().min(15).max(240),
  }),
  z.object({
    venueId: z.string().min(1),
    kind: z.literal('frames'),
    amount: z.number().int().min(1).max(20),
  }),
]);
export type BuyTicketRequest = z.infer<typeof BuyTicketRequest>;

export interface TicketDto {
  id: string;
  venueId: string;
  ownerId: string;
  kind: (typeof TICKET_KINDS)[number];
  /** minutes (time) or frames (frames) */
  purchased: number;
  consumed: number;
  createdAt: number;
  payment: { provider: 'simulated' };
}

// ---- Demo venue catalog --------------------------------------------------------
// MVP shortcut: a fixed catalog shared by the services. It is replaced by venue-service + PostgreSQL/PostGIS
// (see docs/06-data-and-multitenancy.md). Names are FICTIONAL demo data; coordinates are approximate areas of Yaounde.

export interface VenueDto {
  id: string;
  name: string;
  district: string;
  lat: number;
  lng: number;
  tableCount: number;
  amenities: string[];
}
export const DEMO_TENANT = 'demo';
export const DEMO_VENUES: readonly VenueDto[] = [
  {
    id: 'v-bastos',
    name: 'Le Triangle Bastos (demo)',
    district: 'Bastos',
    lat: 3.8962,
    lng: 11.5108,
    tableCount: 4,
    amenities: ['bar', 'wifi', 'ac'],
  },
  {
    id: 'v-mvogada',
    name: 'Chez Maxime Billard (demo)',
    district: 'Mvog-Ada',
    lat: 3.8731,
    lng: 11.5283,
    tableCount: 2,
    amenities: ['bar'],
  },
  {
    id: 'v-essos',
    name: 'Break Club Essos (demo)',
    district: 'Essos',
    lat: 3.8695,
    lng: 11.5427,
    tableCount: 6,
    amenities: ['bar', 'wifi', 'tournaments'],
  },
  {
    id: 'v-omnisports',
    name: 'Cue & Co Omnisports (demo)',
    district: 'Omnisports',
    lat: 3.8838,
    lng: 11.5232,
    tableCount: 3,
    amenities: ['wifi', 'snacks'],
  },
  {
    id: 'v-biyem',
    name: 'Salle Biyem-Assi (demo)',
    district: 'Biyem-Assi',
    lat: 3.8392,
    lng: 11.4891,
    tableCount: 2,
    amenities: ['snacks'],
  },
];
