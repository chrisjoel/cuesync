/**
 * Reads one public fecabi.org page (WordPress posts route, then the homepage).
 * Outbound hosts are fixed: https://fecabi.org and, only if that page redirects, https://www.fecabi.org.
 * Callers cannot pass a URL. This is not a proxy.
 */

export const FECABI_NEWS_PATH = '/v1/public/fecabi/news';

export const FECABI_DOWN_MESSAGE =
  'Les derniers articles sont sur fecabi.org. Les annonces ci-dessous sont celles déjà enregistrées. Le bouton ouvre le site.';

export const FECABI_ROBOTS_MESSAGE =
  'fecabi.org interdit cette page dans son robots.txt. Les annonces déjà enregistrées restent affichées.';

export const FECABI_EMPTY_MESSAGE =
  'fecabi.org n’a renvoyé aucun article. Les annonces déjà enregistrées restent affichées.';

const UA = 'CueSyncFecabiNews/1.0 (public page reader; +https://fecabi.org)';
const TOKEN = 'cuesyncfecabinews';
const TIMEOUT_MS = 8_000;
const CACHE_MS = 3 * 60 * 1000;
const PAGE_CAP = 1_000_000;

const ROBOTS_URL = 'https://fecabi.org/robots.txt';
const WP_URL = 'https://fecabi.org/wp-json/wp/v2/posts?per_page=6&_fields=id,date,link,title,excerpt';
const HOME_URL = 'https://fecabi.org/';

export interface FecabiItem {
  id: string;
  title: string;
  summary: string;
  externalUrl: string;
  tag: 'FECABI';
  publishedAt: string;
}

export interface FecabiPayload {
  posts: FecabiItem[];
  message?: string;
}

interface Page {
  status: number;
  body: string;
  type: string;
}

/** https only, and only the federation host. Credentials, ports, and other hosts are dropped. */
export function fecabiHttps(value: unknown, base = 'https://fecabi.org/'): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.replace(/&amp;/gi, '&').trim(), base);
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'fecabi.org' && url.hostname !== 'www.fecabi.org') return null;
    if (url.username || url.password || url.port) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function plainFecabiText(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d{1,7});/g, (all, n: string) => {
      const code = Number(n);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function rendered(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'rendered' in value) {
    return String((value as { rendered: unknown }).rendered ?? '');
  }
  return '';
}

function publishedDay(value: unknown): string {
  const day = String(value ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

function articlePath(url: string): boolean {
  const parsed = new URL(url);
  const path = parsed.pathname.toLowerCase();
  const denied = ['/feed', '/wp-json', '/wp-admin', '/wp-login.php', '/xmlrpc.php', '/cdn-cgi'];
  if (denied.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(prefix)))
    return false;
  if (path !== '/' && path !== '') return true;
  return parsed.searchParams.has('p') || parsed.searchParams.has('page_id');
}

/** WordPress REST list. HTML in title and excerpt is reduced to text. Non-fecabi links are dropped. */
export function fecabiPostsFromWp(payload: unknown): FecabiItem[] {
  if (!Array.isArray(payload)) return [];
  const posts: FecabiItem[] = [];
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const link = fecabiHttps(row.link);
    const title = plainFecabiText(rendered(row.title)).slice(0, 140);
    if (!link || !title || !articlePath(link)) continue;
    const summary = plainFecabiText(rendered(row.excerpt)).slice(0, 280);
    posts.push({
      id: `fecabi-${String(row.id ?? title).slice(0, 24)}`,
      title,
      summary: summary || 'Article publié sur fecabi.org.',
      externalUrl: link,
      tag: 'FECABI',
      publishedAt: publishedDay(row.date),
    });
  }
  return posts.slice(0, 6);
}

function blocksFrom(html: string): string[] {
  const articles = [...html.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/gi)].map((match) => match[0]);
  if (articles.length) return articles;
  return [...html.matchAll(/<h[1-3]\b[^>]*>[\s\S]*?<\/h[1-3]>/gi)].map((match) => match[0]);
}

function blockLink(block: string): string | null {
  const preferred = /<h[1-3]\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(block);
  const candidates = preferred?.[1] ? [preferred[1]] : [];
  for (const match of block.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    if (match[1]) candidates.push(match[1]);
  }
  for (const href of candidates) {
    const url = fecabiHttps(href);
    if (url && articlePath(url)) return url;
  }
  return null;
}

function blockTitle(block: string): string {
  const heading = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(block);
  const fromHeading = plainFecabiText(heading?.[1] ?? '');
  if (fromHeading) return fromHeading.slice(0, 140);
  const anchor = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(block);
  return plainFecabiText(anchor?.[1] ?? '').slice(0, 140);
}

/** Public HTML listing. Only https article links on fecabi.org are kept. */
export function fecabiPostsFromHtml(html: string): FecabiItem[] {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
  const posts: FecabiItem[] = [];
  const seen = new Set<string>();
  for (const block of blocksFrom(clean)) {
    const link = blockLink(block);
    const title = blockTitle(block);
    if (!link || !title || seen.has(link)) continue;
    seen.add(link);
    const dated = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(block);
    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const summary = plainFecabiText(paragraph?.[1] ?? '').slice(0, 280);
    const slug = new URL(link).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
    posts.push({
      id: `fecabi-${(slug || title).slice(0, 24)}`,
      title,
      summary: summary || 'Article publié sur fecabi.org.',
      externalUrl: link,
      tag: 'FECABI',
      publishedAt: publishedDay(dated?.[1] ?? ''),
    });
    if (posts.length === 6) break;
  }
  return posts;
}

interface RobotRule {
  allow: boolean;
  path: string;
}

interface RobotGroup {
  agents: string[];
  rules: RobotRule[];
}

/** Original robots.txt prefix rules. A specific CueSync group wins over `*`. Empty Disallow allows. */
export function robotsAllows(body: string, path: string): boolean {
  const groups: RobotGroup[] = [];
  let current: RobotGroup | null = null;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const split = line.indexOf(':');
    if (split < 0) continue;
    const key = line.slice(0, split).trim().toLowerCase();
    const value = line.slice(split + 1).trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      if (!current) {
        current = { agents: ['*'], rules: [] };
        groups.push(current);
      }
      current.rules.push({ allow: key === 'allow', path: value });
    }
  }

  const specificity = (agents: string[]) => {
    let best = 0;
    for (const agent of agents) {
      if (agent !== '*' && TOKEN.startsWith(agent)) best = Math.max(best, agent.length);
    }
    return best;
  };

  let bestScore = 0;
  let specific: RobotRule[] = [];
  const wildcard: RobotRule[] = [];
  for (const group of groups) {
    const score = specificity(group.agents);
    if (score > bestScore) {
      bestScore = score;
      specific = [...group.rules];
    } else if (score > 0 && score === bestScore) {
      specific.push(...group.rules);
    }
    if (group.agents.includes('*')) wildcard.push(...group.rules);
  }

  const target = path.startsWith('/') ? path : `/${path}`;
  let winner: { allow: boolean; len: number } | null = null;
  for (const rule of bestScore > 0 ? specific : wildcard) {
    if (!rule.path) continue;
    const exact = rule.path.endsWith('$');
    const prefix = exact ? rule.path.slice(0, -1) : rule.path;
    const hit = exact ? target === prefix : target.startsWith(prefix);
    if (!hit) continue;
    if (!winner || prefix.length > winner.len) winner = { allow: rule.allow, len: prefix.length };
  }
  return winner ? winner.allow : true;
}

async function readAllowed(url: string, fetchImpl: typeof fetch): Promise<Page | 'blocked' | null> {
  let current = url;
  for (let hop = 0; hop < 2; hop++) {
    if (!fecabiHttps(current)) return 'blocked';
    let res: Response;
    try {
      res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': UA, accept: 'text/html, application/json;q=0.9, */*;q=0.1' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (res.url && !fecabiHttps(res.url)) return 'blocked';
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      try {
        current = new URL(next, current).toString();
      } catch {
        return null;
      }
      continue;
    }
    const cap = current.endsWith('/robots.txt') ? 512_000 : PAGE_CAP;
    return {
      status: res.status,
      body: (await res.text()).slice(0, cap),
      type: res.headers.get('content-type') ?? '',
    };
  }
  return null;
}

const CANDIDATES = [
  { url: WP_URL, kind: 'json' as const },
  { url: HOME_URL, kind: 'html' as const },
];

async function collect(fetchImpl: typeof fetch): Promise<{ status: number; body: FecabiPayload }> {
  const robots = await readAllowed(ROBOTS_URL, fetchImpl);
  const rules =
    robots && robots !== 'blocked' && robots.status >= 200 && robots.status < 300 ? robots.body : null;
  let blocked = 0;
  let answered = false;
  for (const page of CANDIDATES) {
    const path = new URL(page.url).pathname;
    if (rules !== null && !robotsAllows(rules, path)) {
      blocked += 1;
      continue;
    }
    const res = await readAllowed(page.url, fetchImpl);
    if (res === 'blocked') continue;
    if (!res || res.status < 200 || res.status >= 300) continue;
    answered = true;
    const posts =
      page.kind === 'json' || res.type.includes('json')
        ? fecabiPostsFromWp(safeJson(res.body))
        : fecabiPostsFromHtml(res.body);
    if (posts.length) return { status: 200, body: { posts } };
  }
  if (blocked === CANDIDATES.length)
    return { status: 200, body: { posts: [], message: FECABI_ROBOTS_MESSAGE } };
  if (!answered) return { status: 503, body: { posts: [], message: FECABI_DOWN_MESSAGE } };
  return { status: 200, body: { posts: [], message: FECABI_EMPTY_MESSAGE } };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

interface Cached {
  expires: number;
  status: number;
  body: FecabiPayload;
}

let memo: Cached | null = null;
let inflight: Promise<Cached> | null = null;

export function resetFecabiCache(): void {
  memo = null;
  inflight = null;
}

/** One in-memory result for a few minutes, so Actualiser does not refetch fecabi.org every click. */
export async function loadFecabiNews(opts?: {
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<{ status: number; body: FecabiPayload }> {
  const now = opts?.now ?? Date.now();
  if (memo && memo.expires > now) return { status: memo.status, body: memo.body };
  if (opts?.now === undefined && inflight) {
    const hit = await inflight;
    return { status: hit.status, body: hit.body };
  }
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const run = (async () => {
    const result = await collect(fetchImpl);
    const cached: Cached = { ...result, expires: now + CACHE_MS };
    memo = cached;
    return cached;
  })();
  if (!opts?.fetchImpl) inflight = run;
  try {
    const hit = await run;
    return { status: hit.status, body: hit.body };
  } finally {
    if (inflight === run) inflight = null;
  }
}

export async function fecabiNewsResponse(): Promise<Response> {
  const { status, body } = await loadFecabiNews();
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}
