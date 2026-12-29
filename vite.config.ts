import { thirdPartyNotices } from './scripts/license-notices.mjs';
import { archiveWorker, portableBuild } from './scripts/portable-build.mjs';
import { extensionCatalog } from './lib/resources/extensions.ts';
import { defineConfig } from 'vite';
import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const inventory = fileURLToPath(new URL('./public/model-data/resource-hashes.json', import.meta.url));
const catalog = fs.existsSync(inventory) ? JSON.parse(fs.readFileSync(inventory, 'utf8')) : null;
const hashes = catalog?.hashes ?? {};
const proofPins = Object.fromEntries(['proof/index.json', 'wasm-z3/z3_bridge.mjs', 'wasm-z3/z3_bridge.wasm']
  .map(file => [file, hashes[file]]));

const project = fileURLToPath(new URL('./', import.meta.url)).replaceAll('\\', '/');
function projectModule(id: string) {
  return id.startsWith(project) ? '/' + id.slice(project.length) : '';
}

const rawBase = process.env.SANDBOX_WEB_BASE || './';
const base = rawBase === './' || rawBase.endsWith('/') ? rawBase : rawBase + '/';

export default defineConfig({
  root: 'web',
  define: {
    'globalThis.__SIZHI_PROOF_PINS__': JSON.stringify(proofPins),
    'globalThis.__SIZHI_ARCHIVE_WORKER__': JSON.stringify(archiveWorker()),
    'globalThis.__SIZHI_PORTABLE__': JSON.stringify(catalog?.version === 2 ? portableBuild(catalog) : null),
    'globalThis.__SIZHI_EXTENSIONS__': JSON.stringify(catalog?.version === 2 ? extensionCatalog(catalog) : {}),
  },
  base,
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [react(), {
    name: 'sizhi-browser-boundary',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of [...chunk.moduleIds, ...chunk.imports, ...chunk.dynamicImports]) {
          const file = id.replaceAll('\\', '/');
          if (isBuiltin(file) || file.includes('__vite-browser-external')
            || /\/(?:adapters\/node-|cli\/|scripts\/)/.test(projectModule(file))) {
            this.error(`浏览器产物 ${chunk.fileName} 含 Node 专用依赖`);
          }
        }
      }
    },
  }, {
    name: 'sizhi-license-notices',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.md', source: thirdPartyNotices() });
    },
  }, {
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
