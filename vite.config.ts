import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const rawBase = process.env.SANDBOX_WEB_BASE || './';
const base = rawBase === './' || rawBase.endsWith('/') ? rawBase : rawBase + '/';

export default defineConfig({
  root: 'web',
  base,
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [react(), {
    name: 'sizhi-external-sqlite-assets',
    enforce: 'pre',
    // The adapter passes already verified WASM bytes. Keep the lazy JS binding, without
    // emitting a second WASM, the deprecated worker or its unused OPFS proxy.
    transform(source, id) {
      if (id.includes('/@sqlite.org/sqlite-wasm/') && id.endsWith('.mjs')) {
        return source.replaceAll('new URL(', 'new globalThis.URL(');
      }
    },
  }],
  worker: { format: 'es' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./', import.meta.url)) },
  },
  build: {
    outDir: '../dist-web',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port: 5179,
  },
});
