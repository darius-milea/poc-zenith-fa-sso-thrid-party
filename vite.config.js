import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Repo root = this config file's own dir. envDir is resolved relative to `root`
// (which is 'web'), so a bare '.' would wrongly point at web/. Pin it absolute.
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

// Pure SPA — no backend. Source lives in web/, build output goes to dist/.
//   npm run dev      → Vite dev server on :5173
//   npm run build    → static bundle in dist/
//   npm run preview  → serve dist/ on :8000 (point ngrok at this)
// envDir '.' so Vite reads the repo-root .env (VITE_* vars), not web/.env.
export default defineConfig({
  root: 'web',
  envDir: repoRoot,
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: { port: 5173 },
  // ngrok host rotates each restart — allow any ngrok subdomain so preview accepts it.
  preview: { port: 8000, allowedHosts: ['.ngrok-free.dev', '.ngrok-free.app', '.ngrok.io'] },
});
