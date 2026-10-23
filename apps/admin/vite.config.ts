import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Served at zeno.midnightpoetry.studio/admin by its own Worker (a route on the
// site's hostname). Files are built into dist/admin so asset URLs match paths.
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  build: {
    outDir: 'dist/admin',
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
