import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The release number lives in src/data/changelog.js (APP_VERSION). Read just
// that line so src/data/appVersion.js can show it without bundling ~860 KB of
// release notes into the entry chunk. It is read once when Vite starts: a
// running `npm run dev` needs a restart to show a newly bumped version. A
// missing or reshaped line fails the build rather than shipping a wrong version.
function readAppVersion() {
  const file = fileURLToPath(new URL('./src/data/changelog.js', import.meta.url));
  const m = readFileSync(file, 'utf8').match(/export const APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!m) throw new Error(`vite.config.js: no "export const APP_VERSION = '…'" line in ${file}`);
  return m[1];
}

/*
 * Vendor chunks (perf plan Phase 2C, Dec 2026). Libraries change far less
 * often than app code, so grouping them keeps their hashed files cached across
 * releases (assets are immutable for a year). Groups only bundle what the
 * pages already import, so a page that does not use charts never downloads
 * the charts chunk. Kept deliberately coarse — a handful of groups, not one
 * file per package.
 */
// A module id inside node_modules (pnpm nests them under .pnpm/<pkg>@<v>/node_modules/).
const pkgRe = (names) => new RegExp(`[\\\\/]node_modules[\\\\/](?:${names.join('|')})[\\\\/]`);

// Rollup also pulls a group's otherwise-unassigned static dependencies into
// that group. A tiny helper shared with the shell (clsx, the CommonJS interop
// helper, use-sync-external-store...) would then make the ENTRY import the
// whole editor or charts chunk — so every helper the shell shares is claimed
// by the always-loaded core group first. Re-check with a build after adding
// a dependency: the entry chunk must import only vendor-react and vendor-msal.
const CORE_HELPERS = /commonjsHelpers|vite[\\/]preload-helper|[\\/]node_modules[\\/](?:clsx|use-sync-external-store|react-is|tiny-invariant|tailwind-merge|axios|dompurify)[\\/]/;

// Only packages a group owns outright (plus the d3 pair two groups share);
// other transitive helpers are left to Rollup.
const VENDOR_GROUPS = [
  // Always needed at boot.
  ['vendor-react', pkgRe(['react', 'react-dom', 'scheduler', 'react-router', 'react-router-dom', '@remix-run[\\\\/]router'])],
  ['vendor-msal', pkgRe(['@azure[\\\\/]msal-browser', '@azure[\\\\/]msal-react'])],
  // Page-only groups: downloaded with the first page that needs them.
  // d3-interpolate/d3-color are shared by recharts (scales) and React Flow
  // (zoom): their own small group, or each would drag the other in.
  ['vendor-d3-shared', pkgRe(['d3-interpolate', 'd3-color'])],
  ['vendor-highcharts', pkgRe(['highcharts', 'highcharts-react-official'])],
  ['vendor-recharts', pkgRe(['recharts', 'victory-vendor', 'd3-scale', 'd3-shape', 'd3-array', 'd3-format', 'd3-time', 'd3-time-format', 'd3-path', 'internmap', 'decimal\\.js-light', '@reduxjs[\\\\/]toolkit', 'redux', 'react-redux', 'reselect', 'immer'])],
  ['vendor-editor', pkgRe(['@tiptap[\\\\/][^\\\\/]+', 'prosemirror-[^\\\\/]+', 'orderedmap', 'rope-sequence', 'w3c-keyname'])],
  ['vendor-flow', pkgRe(['@xyflow[\\\\/][^\\\\/]+', 'classcat', 'd3-zoom', 'd3-drag', 'd3-selection', 'd3-transition', 'elkjs'])],
  ['vendor-maps', pkgRe(['leaflet', 'react-leaflet', '@react-leaflet[\\\\/]core'])],
  ['vendor-markdown', pkgRe(['react-markdown', 'remark-[^\\\\/]+', 'mdast-[^\\\\/]+', 'micromark[^\\\\/]*', 'unified', 'unist-[^\\\\/]+', 'hast-[^\\\\/]+', 'vfile[^\\\\/]*'])],
];

function manualChunks(id) {
  if (CORE_HELPERS.test(id)) return 'vendor-react';
  if (!id.includes('node_modules')) return undefined;
  const hit = VENDOR_GROUPS.find(([, re]) => re.test(id));
  return hit ? hit[0] : undefined; // everything else: Rollup's own chunking
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  resolve: {
    alias: {
      // QA 11-06 #3: Outlook .msg previews. msgreader's iconv-lite needs Node's
      // Buffer (crashes in the browser); the shim decodes with TextDecoder.
      'iconv-lite': fileURLToPath(new URL('./src/components/tickets/attachmentPreview/iconvLiteShim.js', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      // No experimentalMinChunkSize: folding tiny shared chunks (single lucide
      // icons) into neighbours merged icons into the release-notes chunk, so
      // ordinary pages statically imported 790 KB of changelog. Many small
      // files over HTTP/2 are the lesser cost.
      output: { manualChunks },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
