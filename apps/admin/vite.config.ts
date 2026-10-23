import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Served at zeno.midnightpoetry.studio/admin by the zeno-site Worker:
// scripts/assemble-site.mjs copies this build into apps/site/dist/admin.
export default defineConfig({
  base: '/admin/',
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
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler') || id.includes('react-router')) return 'react';
          if (id.includes('node_modules/zod')) return 'zod';
          return undefined;
        },
      },
    },
  },
  server: { port: 5174 },
});
