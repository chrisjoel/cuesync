import { afterEach, describe, expect, it, vi } from 'vitest';
import { route, type Env } from '../src/router';
import {
  FECABI_DOWN_MESSAGE,
  FECABI_ROBOTS_MESSAGE,
  fecabiPostsFromHtml,
  fecabiPostsFromWp,
  loadFecabiNews,
  resetFecabiCache,
  robotsAllows,
} from '../src/fecabi';

const HTML_FIXTURE = `<!doctype html>
<html><head><title>FECABI</title></head><body>
<nav><a href="https://fecabi.org/">Accueil</a></nav>
<article>
  <h2 class="entry-title"><a href="https://fecabi.org/2026/11/championnat/">Championnat <b>national</b></a></h2>
  <time datetime="2026-11-20T08:00:00+00:00">20 novembre 2026</time>
  <div class="entry-summary"><p>Yaoundé &amp; Douala. <script>alert(1)</script>Suite.</p></div>
</article>
<article>
  <h2><a href="http://fecabi.org/insecure">Non</a></h2>
  <p>clair</p>
</article>
<article>
  <h2><a href="https://evil.example/x">Pêche</a></h2>
  <p>ailleurs</p>
</article>
<article>
  <h2><a href="https://user:pass@fecabi.org/secret">Compte</a></h2>
</article>
</body></html>`;

const JSON_FIXTURE = [
  {
    id: 4,
    date: '2026-11-20T08:00:00',
    link: 'https://www.fecabi.org/actu',
    title: { rendered: 'Championnat <b>national</b>' },
    excerpt: { rendered: '<p>Yaoundé &amp; Douala</p>' },
  },
  { id: 5, link: 'https://example.com/x', title: { rendered: 'Non' } },
  { id: 6, link: 'http://fecabi.org/x', title: { rendered: 'Clair' } },
];

const ALLOW_ROBOTS = 'User-agent: *\nDisallow:\n';

function mockFetch(pages: Record<string, Response> | ((url: string) => Response)) {
  const calls: { url: string; ua: string | null }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, ua: new Headers(init?.headers).get('user-agent') });
    if (typeof pages === 'function') return pages(url);
    const hit = pages[url];
    if (!hit) return new Response('', { status: 404 });
    return hit.clone();
  };
  return { calls, fetchImpl };
}

function textResponse(body: string, status: number, type: string): Response {
  return new Response(body, { status, headers: { 'content-type': type } });
}

afterEach(() => {
  resetFecabiCache();
  vi.unstubAllGlobals();
});

describe('fecabi parsers', () => {
  it('reads a title, date, plain summary and https fecabi.org link from an HTML fixture', () => {
    const posts = fecabiPostsFromHtml(HTML_FIXTURE);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      title: 'Championnat national',
      summary: 'Yaoundé & Douala. Suite.',
      externalUrl: 'https://fecabi.org/2026/11/championnat/',
      publishedAt: '2026-11-20',
      tag: 'FECABI',
    });
    expect(posts[0]?.summary.includes('alert')).toBe(false);
  });

  it('reads the WordPress JSON fixture and drops other hosts and cleartext', () => {
    const posts = fecabiPostsFromWp(JSON_FIXTURE);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: 'fecabi-4',
      title: 'Championnat national',
      summary: 'Yaoundé & Douala',
      externalUrl: 'https://www.fecabi.org/actu',
      publishedAt: '2026-11-20',
    });
  });

  it('obeys robots.txt prefix rules and a more specific user-agent', () => {
    expect(robotsAllows('User-agent: *\nDisallow: /wp-admin/\n', '/wp-json/wp/v2/posts')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow: /\n', '/')).toBe(false);
    const specific = [
      'User-agent: *',
      'Disallow:',
      'User-agent: CueSyncFecabiNews',
      'Disallow: /',
      'Allow: /wp-json/wp/v2/posts',
    ].join('\n');
    expect(robotsAllows(specific, '/wp-json/wp/v2/posts')).toBe(true);
    expect(robotsAllows(specific, '/')).toBe(false);
  });
});

describe('loadFecabiNews', () => {
  it('tries the WordPress route first and does not fetch the homepage when it has posts', async () => {
    const { calls, fetchImpl } = mockFetch({
      'https://fecabi.org/robots.txt': textResponse(ALLOW_ROBOTS, 200, 'text/plain'),
      'https://fecabi.org/wp-json/wp/v2/posts?per_page=6&_fields=id,date,link,title,excerpt': textResponse(
        JSON.stringify(JSON_FIXTURE),
        200,
        'application/json',
      ),
    });
    const result = await loadFecabiNews({ fetchImpl, now: 1_000 });
    expect(result.status).toBe(200);
    expect(result.body.posts).toHaveLength(1);
    expect(calls.map((c) => c.url).some((url) => url === 'https://fecabi.org/')).toBe(false);
    expect(calls.every((c) => c.ua?.startsWith('CueSyncFecabiNews/'))).toBe(true);
    expect(
      calls.every(
        (c) => c.url.startsWith('https://fecabi.org/') || c.url.startsWith('https://www.fecabi.org/'),
      ),
    ).toBe(true);

    const again = await loadFecabiNews({ fetchImpl, now: 1_000 + 60_000 });
    expect(again.body.posts).toHaveLength(1);
    expect(calls).toHaveLength(2);

    await loadFecabiNews({ fetchImpl, now: 1_000 + 3 * 60 * 1000 + 1 });
    expect(calls.length).toBeGreaterThan(2);
  });

  it('falls back to the homepage when the WordPress route fails', async () => {
    const { calls, fetchImpl } = mockFetch((url) => {
      if (url.endsWith('/robots.txt')) return textResponse(ALLOW_ROBOTS, 200, 'text/plain');
      if (url.includes('wp-json')) return textResponse('nope', 404, 'text/plain');
      if (new URL(url).pathname === '/') return textResponse(HTML_FIXTURE, 200, 'text/html');
      return textResponse('no', 404, 'text/plain');
    });
    const result = await loadFecabiNews({ fetchImpl, now: 5_000 });
    expect(result.body.posts[0]?.title).toBe('Championnat national');
    expect(calls.map((c) => new URL(c.url).hostname).every((host) => host === 'fecabi.org')).toBe(true);
  });

  it('does not follow a redirect off fecabi.org', async () => {
    const { calls, fetchImpl } = mockFetch((url) => {
      if (url.includes('evil.example')) return textResponse('stolen', 200, 'text/html');
      if (url.endsWith('/robots.txt')) return textResponse(ALLOW_ROBOTS, 200, 'text/plain');
      if (url.includes('wp-json')) {
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } });
      }
      if (new URL(url).pathname === '/') return textResponse(HTML_FIXTURE, 200, 'text/html');
      return textResponse('', 404, 'text/plain');
    });
    const result = await loadFecabiNews({ fetchImpl, now: 9_000 });
    expect(result.body.posts).toHaveLength(1);
    expect(calls.some((c) => c.url.includes('evil.example'))).toBe(false);
  });

  it('skips a page robots.txt disallows and says so when nothing is left', async () => {
    const { calls, fetchImpl } = mockFetch((url) => {
      if (url.endsWith('/robots.txt')) return textResponse('User-agent: *\nDisallow: /\n', 200, 'text/plain');
      return textResponse(HTML_FIXTURE, 200, 'text/html');
    });
    const result = await loadFecabiNews({ fetchImpl, now: 12_000 });
    expect(result.body.posts).toEqual([]);
    expect(result.body.message).toBe(FECABI_ROBOTS_MESSAGE);
    expect(calls.map((c) => c.url)).toEqual(['https://fecabi.org/robots.txt']);
  });

  it('reports the site as down without inventing articles when every fetch fails', async () => {
    const { fetchImpl } = mockFetch(() => {
      throw new Error('tls');
    });
    const result = await loadFecabiNews({ fetchImpl, now: 15_000 });
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ posts: [], message: FECABI_DOWN_MESSAGE });
  });
});

describe('GET /v1/public/fecabi/news', () => {
  const env = {
    ORIGIN_URL: 'https://origin.internal',
    ORIGIN_SHARED_SECRET: 'origin-secret',
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  } as unknown as Env;

  it('ignores a caller-supplied url and never contacts another host', async () => {
    const { calls, fetchImpl } = mockFetch({
      'https://fecabi.org/robots.txt': textResponse(ALLOW_ROBOTS, 200, 'text/plain'),
      'https://fecabi.org/wp-json/wp/v2/posts?per_page=6&_fields=id,date,link,title,excerpt': textResponse(
        JSON.stringify(JSON_FIXTURE),
        200,
        'application/json',
      ),
    });
    vi.stubGlobal('fetch', fetchImpl);
    const res = await route(
      new Request('https://edge/v1/public/fecabi/news?url=https://evil.example/steal'),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { posts: { title: string; externalUrl: string }[] };
    expect(body.posts[0]?.title).toBe('Championnat national');
    expect(body.posts[0]?.externalUrl).toBe('https://www.fecabi.org/actu');
    expect(calls.some((c) => c.url.includes('evil.example') || c.url.includes('origin.internal'))).toBe(
      false,
    );

    const again = await route(new Request('https://edge/v1/public/fecabi/news'), env);
    expect(again.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('refuses other methods and a limited client before any outbound fetch', async () => {
    const { calls, fetchImpl } = mockFetch(() => textResponse('no', 200, 'text/plain'));
    vi.stubGlobal('fetch', fetchImpl);
    const posted = await route(new Request('https://edge/v1/public/fecabi/news', { method: 'POST' }), env);
    expect(posted.status).toBe(405);
    const limited = {
      ...env,
      RATE_LIMITER: { limit: async () => ({ success: false }) },
    } as unknown as Env;
    const blocked = await route(new Request('https://edge/v1/public/fecabi/news'), limited);
    expect(blocked.status).toBe(429);
    expect(calls).toHaveLength(0);
  });
});
