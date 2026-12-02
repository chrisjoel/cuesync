import { SESSION_KEY, type MeView, type PublicHall, type TMatch, type Tournament } from './domain';
import { apiUrl } from './api-url';

const TOKEN_KEY = 'cuesync.jeton';
const PUBLIC_CACHE = 'cuesync.public.v1';
const BOARD_CACHE = 'cuesync.tableau.v1';

export const OFFLINE_ACCOUNT =
  'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.';

export class ApiError extends Error {
  readonly offline: boolean;
  readonly status: number;

  constructor(message: string, offline: boolean, status = 0) {
    super(message);
    this.offline = offline;
    this.status = status;
  }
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

type SessionPayload = { token: string } & MeView;

export function readToken(): string | null {
  try {
    sessionStorage.removeItem(SESSION_KEY);
    const value = sessionStorage.getItem(TOKEN_KEY);
    return value || null;
  } catch {
    return null;
  }
}

export function writeToken(token: string | null): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* navigation privée */
  }
}

export function readPublicCache(): PublicHall[] | null {
  try {
    const raw = localStorage.getItem(PUBLIC_CACHE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicHall[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writePublicCache(halls: PublicHall[]): void {
  try {
    localStorage.setItem(PUBLIC_CACHE, JSON.stringify(halls));
  } catch {
    /* quota */
  }
}

export function readBoardCache(code: string): PublicBoard | null {
  try {
    const raw = localStorage.getItem(BOARD_CACHE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicBoard;
    if (parsed?.tournament?.publicId !== code) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeBoardCache(board: PublicBoard): void {
  try {
    localStorage.setItem(BOARD_CACHE, JSON.stringify(board));
  } catch {
    /* quota */
  }
}

async function ask<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body != null && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (token) headers.set('authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...init, headers });
  } catch {
    throw new ApiError(OFFLINE_ACCOUNT, true);
  }
  if (res.status === 204) return undefined as T;
  let payload: { message?: string } | null;
  try {
    payload = (await res.json()) as { message?: string };
  } catch {
    payload = null;
  }
  if (!res.ok) {
    throw new ApiError(payload?.message || 'Le serveur n’a pas pu répondre.', false, res.status);
  }
  return payload as T;
}

function authBody(phone: string, password: string): string {
  return JSON.stringify({ phone, password });
}

export function registerAccount(phone: string, password: string): Promise<SessionPayload> {
  return ask('/produit/comptes', { method: 'POST', body: authBody(phone, password) });
}

export function loginAccount(phone: string, password: string): Promise<SessionPayload> {
  return ask('/produit/sessions', { method: 'POST', body: authBody(phone, password) });
}

export function logoutAccount(token: string): Promise<void> {
  return ask('/produit/sessions', { method: 'DELETE' }, token);
}

export function loadMe(token: string): Promise<MeView> {
  return ask('/produit/moi', {}, token);
}

export function saveProfile(
  token: string,
  patch: { nickname?: string; fullName?: string; city?: string; region?: string; fecabiLicense?: string },
): Promise<MeView> {
  return ask('/produit/moi', { method: 'PATCH', body: JSON.stringify(patch) }, token);
}

export function loadCatalog(): Promise<PublicHall[]> {
  return ask<{ halls: PublicHall[] }>('/produit/public/salles').then((body) => body.halls);
}

export function loadBoard(code: string): Promise<PublicBoard> {
  return ask<{ board: PublicBoard }>(`/produit/public/tableaux/${encodeURIComponent(code)}`).then(
    (body) => body.board,
  );
}

export interface HallPlan {
  normalCount: number;
  twelveCount: number;
  normalPrice?: number;
  twelvePrice?: number;
  normalGames?: number;
  twelveMinutes?: number;
}

export function createHall(
  token: string,
  input: {
    name: string;
    city: string;
    neighborhood?: string;
    region?: string;
    hours?: string;
    address?: string;
    phone?: string;
    lat?: number;
    lng?: number;
    plan: HallPlan;
  },
): Promise<MeView> {
  return ask('/produit/salles', { method: 'POST', body: JSON.stringify(input) }, token);
}

export function saveHall(
  token: string,
  venueId: string,
  patch: {
    name?: string;
    city?: string;
    neighborhood?: string;
    region?: string;
    hours?: string;
    liveUrl?: string;
    liveOn?: boolean;
    address?: string;
    phone?: string;
    plan?: HallPlan;
  },
): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) },
    token,
  );
}

export function sellOnServer(
  token: string,
  venueId: string,
  input: { tableId: string; payment: string; playerPhone?: string },
): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/tickets`,
    { method: 'POST', body: JSON.stringify(input) },
    token,
  );
}

export function frameOnServer(token: string, venueId: string, tableId: string): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/tables/${encodeURIComponent(tableId)}/partie`,
    { method: 'POST' },
    token,
  );
}

export function extendOnServer(
  token: string,
  venueId: string,
  tableId: string,
  payment: string,
): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/tables/${encodeURIComponent(tableId)}/prolonger`,
    { method: 'POST', body: JSON.stringify({ payment }) },
    token,
  );
}

export function openService(token: string, venueId: string): Promise<MeView> {
  return ask(`/produit/salles/${encodeURIComponent(venueId)}/service`, { method: 'POST', body: '{}' }, token);
}

export function closeService(
  token: string,
  venueId: string,
  declared: number,
  notes: string,
): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/service/cloture`,
    { method: 'POST', body: JSON.stringify({ declared, notes }) },
    token,
  );
}

export function drawOnServer(token: string, venueId: string, names: string[]): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/tableau`,
    { method: 'PUT', body: JSON.stringify({ names }) },
    token,
  );
}

export function winOnServer(
  token: string,
  venueId: string,
  matchId: string,
  winnerId: string,
): Promise<MeView> {
  return ask(
    `/produit/salles/${encodeURIComponent(venueId)}/tableau/${encodeURIComponent(matchId)}`,
    { method: 'POST', body: JSON.stringify({ winnerId }) },
    token,
  );
}
