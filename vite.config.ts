import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const rawBase = process.env.SANDBOX_WEB_BASE || './';
const base = rawBase === './' || rawBase.endsWith('/') ? rawBase : rawBase + '/';

export default defineConfig({
  root: 'web',
  base,
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [react()],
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
