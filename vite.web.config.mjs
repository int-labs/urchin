import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

// Builds the interview client (src/renderer) into out/web. Its CSS goes through the
// design system's stylesheet, as the admin's does; the server and Electron load the result
export default defineConfig({
  root: path.join(root, 'src', 'renderer'),
  // Relative asset paths: Electron opens the page from disk, the server from /
  base: './',
  plugins: [tailwindcss()],
  server: {
    port: 5174,
    strictPort: true,
    // The design system is linked from ../design-system, outside the Vite root
    fs: { allow: [root] }
  },
  build: {
    outDir: path.join(root, 'out', 'web'),
    emptyOutDir: true
  }
});
