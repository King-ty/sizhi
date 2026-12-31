#!/usr/bin/env node
import fs from 'node:fs';
import { checkResources } from '../adapters/node-resource-inventory.ts';
import { currentRelease } from './runtime-hashes.mjs';
import { filesFor } from '../lib/resources/manifest.ts';

const m = checkResources('public', 'standard', currentRelease);
const { models, laws, corpusFiles, wasmPacks, linked } = m.stats;
const lines = [
  '<!-- begin resource stats -->',
  `程序版本 ${m.applicationVersion}，清单格式 v${m.version}，上游提交 ${m.upstreamCommit}。`,
  '',
  '| 标准离线版 | 构建统计 |',
  '| --- | ---: |',
  `| 模型 | ${models} |`,
  `| 语料分包 | ${laws} |`,
  `| 锁定语料文件 | ${corpusFiles} |`,
  `| Lean 模型 WASM 分包 | ${wasmPacks} |`,
  `| 关系图中连接到主法条的模型 | ${linked} |`,
  `| 必需资源文件 | ${filesFor(m, 'standard').length} |`,
  '<!-- end resource stats -->',
];
const filename = 'docs/STATUS.md';
const source = fs.readFileSync(filename, 'utf8');
const start = source.indexOf(lines[0]);
const stop = source.indexOf(lines[lines.length - 1]);
if (start < 0 || stop < start) throw new Error('缺少构建统计标记。');
const next = source.slice(0, start) + lines.join('\n') + source.slice(stop + lines[lines.length - 1].length);
if (process.argv.includes('--check')) {
  if (source !== next) throw new Error('构建统计已变化，请运行 npm run status:build 并审核统计。');
} else fs.writeFileSync(filename, next);
