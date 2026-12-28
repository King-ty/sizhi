// Compute SHA-256 checksums for runtime resource files (for CachedHttpSource fail-closed verification).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function computeResourceHashes(publicDir) {
  const hashes = {};
  const addIfFile = (rel) => {
    const p = path.join(publicDir, rel);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) hashes[rel] = sha256File(p);
  };

  for (const rel of [
    'model-data/models-index.json',
    'model-data/corpus-bundle.json',
    'model-data/corpus-registry.json',
    'model-data/graph-pack-index.json',
    'model-data/law-basis.json',
    'wasm/wasm-packs.json',
  ]) {
    addIfFile(rel);
  }

  for (const sub of ['model-data/spec-packs', 'model-data/corpus-packs', 'model-data/search-packs', 'model-data/search-sqlite', 'model-data/graph-packs']) {
    const dir = path.join(publicDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const fn of fs.readdirSync(dir).sort()) {
      if (fn.startsWith('.')) continue;
      if (fn.endsWith('.tmp.sqlite') || fn.endsWith('.sqlite')) continue;
      if (sub === 'model-data/spec-packs' || sub === 'model-data/corpus-packs') {
        if (fn.endsWith('.json')) addIfFile(`${sub}/${fn}`);
      } else {
        addIfFile(`${sub}/${fn}`);
      }
    }
  }

  const wasmIdxPath = path.join(publicDir, 'wasm/wasm-packs.json');
  if (fs.existsSync(wasmIdxPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(wasmIdxPath, 'utf8'));
      for (const pack of idx.packs || []) {
        if (pack.wasm) addIfFile(`wasm/${pack.wasm}`);
        if (pack.mjs) addIfFile(`wasm/${pack.mjs}`);
      }
    } catch { /* ignore malformed index here; runtime fails closed */ }
  }
  return hashes;
}

export function writeResourceHashes(publicDir) {
  const hashes = computeResourceHashes(publicDir);
  const outPath = path.join(publicDir, 'model-data/resource-hashes.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ format: 'sizhi-resource-hashes', version: 1, hashes }), 'utf8');
  return hashes;
}
