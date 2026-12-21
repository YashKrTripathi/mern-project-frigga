import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Dev server on 5173 — the origin the server allowlists (R10) — proxying /api to the
 * Express server on 4000.
 *
 * WHY a proxy instead of calling http://localhost:4000 directly from the browser: the
 * request then never leaves the 5173 origin, so a misconfigured CLIENT_ORIGIN cannot be
 * "fixed" by widening CORS during development. The allowlist stays honest, and the same
 * relative /api paths work behind one reverse proxy in production.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: false
      }
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: false
  }
});
