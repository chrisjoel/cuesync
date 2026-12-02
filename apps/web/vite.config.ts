import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
import { fecabiNewsResponse } from '../edge-gateway/src/fecabi';

const comptoirTarget = process.env.COMPTOIR_URL ?? 'http://127.0.0.1:8790';
const comptoirOriginSecret = process.env.COMPTOIR_ORIGIN_SHARED_SECRET;

const FECABI_DOWN =
  'Les derniers articles sont sur fecabi.org. Les annonces ci-dessous sont celles déjà enregistrées. Le bouton ouvre le site.';

/** Fixed path only. The handler ignores the query string and cannot fetch an arbitrary URL. */
function fecabiDevRoute(): Plugin {
  return {
    name: 'fecabi-news',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (path !== '/v1/public/fecabi/news') {
          next();
          return;
        }
        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ posts: [], message: 'Méthode non autorisée.' }));
          return;
        }
        void fecabiNewsResponse()
          .then(async (response) => {
            res.statusCode = response.status;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.setHeader('cache-control', 'no-store');
            res.end(await response.text());
          })
          .catch(() => {
            res.statusCode = 503;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ posts: [], message: FECABI_DOWN }));
          });
      });
    },
  };
}

// In dev, the browser talks only to Vite (same origin, so no CORS), and Vite forwards:
//   /v1/public/fecabi/news -> the fixed reader above (not the proxy; query string is ignored)
//   /v1/*   -> edge gateway (wrangler dev, 8787), including the WebSocket upgrade (ws: true)
//   /auth/* -> the dev-only identity provider (8788). In production a real IdP replaces it.
//   /produit/* -> comptoir (8790): phone accounts, till, catalog, bracket. Local only.
export default defineConfig({
  plugins: [
    fecabiDevRoute(),
    {
      name: 'production-csp',
      transformIndexHtml(html, ctx) {
        if (ctx.server) return html;
        const csp = [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "img-src 'self' data:",
          "font-src 'self' https://fonts.gstatic.com",
          "connect-src 'self' https://*.cuesync.app wss://*.cuesync.app",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
          "object-src 'none'",
        ].join('; ');
        return html.replace(
          '<head>',
          `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        );
      },
    },
  ],
  build: { target: 'es2020', sourcemap: true }, // es2020 keeps the bundle friendly to low-end phones
  server: {
    proxy: {
      '/v1': { target: 'http://127.0.0.1:8787', changeOrigin: true, ws: true },
      '/auth': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/auth/, ''),
      },
      '/produit': {
        target: comptoirTarget,
        changeOrigin: true,
        ...(comptoirOriginSecret ? { headers: { 'x-origin-secret': comptoirOriginSecret } } : {}),
        rewrite: (p) => p.replace(/^\/produit/, ''),
      },
    },
  },
});
