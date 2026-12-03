import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

// Production builds get a strict Content-Security-Policy. The dev server can't use it:
// React's fast refresh injects an inline script that the policy would block.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "connect-src 'self'"
].join('; ');

const cspOnBuild = {
  name: 'urchin-csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }
  ]
};

// Builds the databank UI (src/databank) into out/databank, which the main process loads
export default defineConfig({
  root: path.join(root, 'src', 'databank'),
  // Relative asset paths, because the built page is opened from disk with file://
  base: './',
  plugins: [react(), tailwindcss(), cspOnBuild],
  resolve: {
    // The design system has its own copy of React for Storybook; the app must use one React
    dedupe: ['react', 'react-dom']
  },
  server: {
    port: 5173,
    strictPort: true,
    // The design system is linked from ../design-system, outside the Vite root
    fs: { allow: [root] }
  },
  build: {
    outDir: path.join(root, 'out', 'databank'),
    emptyOutDir: true
  }
});
