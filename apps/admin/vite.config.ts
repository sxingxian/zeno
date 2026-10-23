import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Served at zeno.midnightpoetry.studio/admin by the zeno-site Worker:
// scripts/assemble-site.mjs copies this build into apps/site/dist/admin.
// Which commit this build is, shown on the sign-in card, so a stale deploy is easy to spot.
// Cloudflare Workers Builds sets WORKERS_CI_COMMIT_SHA; GitHub Actions sets GITHUB_SHA.
const build = (process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA || 'local').slice(0, 7);

export default defineConfig({
  base: '/admin/',
  define: { __BUILD__: JSON.stringify(build) },
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@supabase')) return 'supabase';
          if (
            id.includes('node_modules/react') ||
            id.includes('node_modules/scheduler') ||
            id.includes('react-router')
          )
            return 'react';
          if (id.includes('node_modules/zod')) return 'zod';
          return undefined;
        },
      },
    },
  },
  server: { port: 5174 },
});
