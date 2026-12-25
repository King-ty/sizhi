#!/usr/bin/env node
// Thin CLI shell reusing lib/ core and ModelBridge via Node type stripping.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StaticRunner } from '../lib/bridge/static-runner.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(ROOT, 'public/model-data');

const bridge = new StaticRunner({
  manifestUrl: path.join(dataDir, 'manifest.json'),
  fetchJson: async (url) => JSON.parse(fs.readFileSync(url, 'utf8')),
});

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'list') {
  const list = await bridge.listModels({ text: rest.join(' ') || undefined });
  for (const m of list) console.log(`${m.id}\t${m.lawTitle} 第${m.article}条\t${m.precomputeMode}`);
  console.log(`共 ${list.length} 个模型`);
} else if (cmd === 'show' && rest[0]) {
  const spec = await bridge.getModelSpec(rest[0]);
  console.log(spec.quote);
  console.log(`conclusion: ${spec.conclusion}`);
} else {
  console.log('用法：node --experimental-strip-types cli/sandbox.mjs list [关键词] | show <modelId>');
}
