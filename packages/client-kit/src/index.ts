/**
 * Browser helpers shared by the player app and the venue screen:
 * session storage, a tiny API client, a self-reconnecting WebSocket, and an SSE reader built on fetch().
 * No framework and no DOM assumptions beyond fetch/WebSocket/localStorage, so everything is unit-testable.
 */

export interface Session {
  token: string;
  expiresAt: number;
  user: { id: string; username: string; displayName: string; roles: string[]; tenantId: string };
}

const KEY = 'cuesync.session';

export function loadSession(now = Date.now()): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null;
    return s && s.expiresAt > now + 5_000 ? s : null; // expired tokens are useless: treat as logged out
  } catch {
    return null;
  }
}
export function saveSession(s: Session | null): void {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the session simply will not survive a reload */
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(`${status} ${code}`);
  }
}

export async function authRequest(
  kind: 'login' | 'register',
  body: Record<string, string>,
): Promise<Session> {
  const res = await fetch(`/auth/${kind}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<Session> & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error');
  return data as Session;
}

/** JSON API client. `onUnauthorized` fires on a 401 (token expired) so the UI can go back to the login screen. */
export function createApi(getToken: () => string | undefined, onUnauthorized: () => void = () => {}) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = getToken();
    const res = await fetch(path, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) onUnauthorized();
    const data = (await res.json().catch(() => null)) as T & { error?: string };
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? 'error');
    return data;
  }
  return {
    get: <T>(p: string) => call<T>('GET', p),
    post: <T>(p: string, b: unknown) => call<T>('POST', p, b),
  };
}

/** Delay before reconnect attempt n (0-based): exponential, capped, with jitter so 500 phones do not reconnect in lockstep. */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(30_000, 1_000 * 2 ** attempt);
  return Math.round(base / 2 + rand() * (base / 2));
}

export type LiveStatus = 'connecting' | 'live' | 'offline';

/**
 * WebSocket that reconnects by itself. The server sends a full snapshot on every connect, so a reconnect
 * is also a resync: no missed message can leave the screen wrong for long.
 */
export function connectLive(opts: {
  venueId: string;
  token: string;
  onMessage: (m: Record<string, unknown>) => void;
  onStatus: (s: LiveStatus) => void;
}) {
  let ws: WebSocket | undefined;
  let attempt = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    if (closed) return;
    opts.onStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(
      `${proto}://${location.host}/v1/venues/${encodeURIComponent(opts.venueId)}/live?access_token=${encodeURIComponent(opts.token)}`,
    );
    ws.onopen = () => {
      attempt = 0;
      opts.onStatus('live');
    };
    ws.onmessage = (e) => {
      try {
        opts.onMessage(JSON.parse(String(e.data)));
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = () => {
      opts.onStatus('offline');
      if (!closed) timer = setTimeout(open, backoffMs(attempt++));
    };
    ws.onerror = () => ws?.close();
  };
  open();
  return {
    send: (m: unknown) => ws?.readyState === WebSocket.OPEN && (ws.send(JSON.stringify(m)), true),
    close: () => {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}

/** Parse SSE text into events. Exported for tests. Returns the events and the unfinished remainder. */
export function parseSse(buffer: string): { events: { event: string; data: string }[]; rest: string } {
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  const events = parts
    .map((block) => {
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(':')) continue; // comment / heartbeat
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      return { event, data: data.join('\n') };
    })
    .filter((e) => e.data !== '' || e.event !== 'message');
  return { events, rest };
}

/**
 * Server-Sent Events over fetch(). (The built-in EventSource cannot send an Authorization header.)
 * Reconnects with backoff until `signal` aborts.
 */
export async function streamEvents(
  url: string,
  token: string,
  onEvent: (e: { event: string; data: string }) => void,
  signal: AbortSignal,
): Promise<void> {
  let attempt = 0;
  while (!signal.aborted) {
    try {
      const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      attempt = 0;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const { events, rest } = parseSse(buf);
        buf = rest;
        events.forEach(onEvent);
      }
    } catch {
      if (signal.aborted) return;
    }
    await new Promise((r) => setTimeout(r, backoffMs(attempt++)));
  }
}

/** Phone clocks are often wrong. Estimate (server - local) from a server timestamp so countdowns use server time. */
export function clockOffset(serverAt: number, localNow = Date.now()): number {
  return serverAt - localNow;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function distanceLabel(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}
