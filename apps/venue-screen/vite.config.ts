import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2020', sourcemap: true },
  server: {
    port: 5174,
    proxy: {
      '/v1': { target: 'http://127.0.0.1:8787', changeOrigin: true, ws: true },
      '/auth': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/auth/, ''),
      },
    },
  },
});
