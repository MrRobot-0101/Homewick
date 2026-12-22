import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import bootScript from './scripts/boot-script';
import legacyCss from './scripts/legacy-css';

// Dev: Vite serves the app and proxies the API to the Homewick server (HOMEWICK_API, or the older HEARTH_API).
const api = process.env.HOMEWICK_API ?? process.env.HEARTH_API ?? 'http://localhost:4000';

/*
 * The oldest browsers the build supports: Chrome / Android System WebView 89 (older wall
 * tablets; see docs/PHONES.md), Safari 15 (iOS 15), Firefox 89. esbuild lowers newer JavaScript and CSS syntax to
 * suit (CSS nesting, for one); scripts/legacy-css.ts adds the fallbacks esbuild can't (color-mix(),
 * container queries). Newer features with no fallback must degrade on their own.
 */
const browsers = ['chrome89', 'edge89', 'firefox89', 'safari15'];
const src = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Each long-press shortcut has its own glyph (rendered by scripts/gen-icons.mjs), so Android does not draw them as white squares or three identical houses. */
const shortcutIcons = (name: 'event' | 'shopping' | 'ember') => [
  { src: `/icons/shortcut-${name}-96.png`, sizes: '96x96', type: 'image/png' },
  { src: `/icons/shortcut-${name}-192.png`, sizes: '192x192', type: 'image/png' },
  { src: `/icons/shortcut-${name}-maskable-192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
];

export default defineConfig({
  plugins: [
    react(),
    bootScript(browsers),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false,
      // Behind a login gate such as Pangolin, Chrome would fetch the manifest without the sign-in cookie,
      // get the gate's login page back, and refuse to install ("This app cannot be installed").
      useCredentials: true,
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'], maximumFileSizeToCacheInBytes: 4_000_000 },
      manifest: {
        // `id` stays unset (so it is the start_url, '/') and start_url stays '/': apps installed before the rename update in place.
        name: 'Homewick',
        short_name: 'Homewick',
        description: 'Homewick by RalphTech: our family calendar, lists, chores and photos. Your home. Your life. Your way.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        // Woodland: background and primary.
        background_color: '#F5F1E8',
        theme_color: '#123D30',
        categories: ['productivity', 'lifestyle'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Without icons Android draws each shortcut as a plain white square. The maskable one is preferred where supported.
        shortcuts: [
          { name: 'Add event', url: '/calendar?new=1', icons: shortcutIcons('event') },
          { name: 'Shopping list', url: '/lists?type=shopping', icons: shortcutIcons('shopping') },
          { name: 'Ask Ember', url: '/assistant', icons: shortcutIcons('ember') },
        ],
        share_target: {
          action: '/share-target',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'photos', accept: ['image/*'] }] },
        },
      },
    }),
  ],
  css: {
    postcss: {
      plugins: [
        legacyCss({
          paletteFiles: [src('./src/styles/palettes.css'), src('./src/styles/tokens.css')],
          containers: [
            // Today (.home): the whole page width on phones and tablets; less the 232px sidebar from 900px.
            { file: /features[\\/]home[\\/]home\.css$/, narrow: 0, wide: 232, breakpoint: 900 },
            // Discover's tabs (.dsc-tab): the page less its 16px margins; less the sidebar too from 900px.
            { file: /features[\\/]discover[\\/]discover\.css$/, narrow: 32, wide: 296, breakpoint: 900 },
          ],
        }),
      ],
    },
  },
  server: {
    host: true,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/media': { target: api, changeOrigin: false },
      '/ical': { target: api, changeOrigin: false },
    },
  },
  build: { target: browsers, cssTarget: browsers, sourcemap: false },
});
