import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      includeAssets: ['favicon-32.png', 'apple-touch-icon.png', 'icons/*.png'],
      manifest: {
        id: '/',
        name: 'Zeno',
        short_name: 'Zeno',
        description: 'Scan a receipt and split it fairly, item by item.',
        lang: 'en-SG',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#F6F1E7',
        theme_color: '#F6F1E7',
        categories: ['finance', 'productivity', 'utilities'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Scan a receipt', url: '/scan', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        // Never cache API calls, auth or anything cross-origin: bills are personal.
        navigateFallbackDenylist: [/^\/api\//, /^\/niko-link/],
        // Superior Niko's linking page is its own page, always from the network.
        globIgnores: ['**/node_modules/**/*', 'niko-link.html'],
        globPatterns: ['**/*.{js,css,html,svg,woff2}', '*.png', 'icons/*.png'],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: ['index.html', 'niko-link.html'],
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
  server: { port: 5173 },
});
