import react from '@astrojs/react';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zeno.midnightpoetry.studio',
  output: 'static',
  trailingSlash: 'never',
  integrations: [react()],
  build: {
    // Keep CSS in files so the Content-Security-Policy needs no inline styles.
    inlineStylesheets: 'never',
    format: 'file',
  },
  devToolbar: { enabled: false },
  vite: {
    build: { assetsInlineLimit: 0 },
  },
});
