#!/usr/bin/env node
// Agent-friendly JSON CLI for model lookup, model execution and claim/answer verification.
// Exit codes: 0 = verified or partial (no failed checks); 1 = verification rejected; 2 = bad request / runtime error.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyClaim } from '../lib/verify/engine.ts';
import { verifyAgentAnswer } from '../lib/verify/answer.ts';
import { getNodeBridge, loadCorpusBundle, loadNodeCorpusResolver, PARAM_FORMAT_HINT } from './node-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `司直 sizhi 法律判断核验 CLI（纯本地离线，不调用外部大模型）

用法（建议 node --experimental-strip-types，或直接用 npm run verify:claim --）：
  verify <claim.json> [--engine wasm|precompute] [--compact]    核验结构化判断 JSON（支持中文 lawTitle / citation）
  verify-text <answer.txt> [--engine wasm|precompute] [--compact] 整段自然语言回答核验（自动挑引文 + 未核主张防刷绿）
  --stdin                                                       从标准输入读取（verify 读 JSON；verify-text 读纯文本）
  list [关键词] [--compact]                                      列出已接入的上游 Lean 模型（JSON）
  spec <modelId>                                                查看模型参数签名、逐字引文与口径说明（JSON）
  run <modelId> <argsJson数组> [--engine wasm|precompute]          用原版 Lean 模型（WASM 现场直调）真算一次

核验退出码：0 = verified 或 partial（无 fail 项，partial 需看报告细节）；1 = rejected（有核验失败项）；2 = 请求格式错误或运行异常。
被核验打回（退出码 1）时，读取 stdout JSON 中的 feedbackForAgent 字段修正后自行决定重试。

参数格式约定：${PARAM_FORMAT_HINT}
`;

function parseArgs(argv) {
  const flags = { engine: 'wasm', compact: false, stdin: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--engine') { flags.engine = argv[++i] || 'wasm'; }
    else if (a === '--compact') flags.compact = true;
    else if (a === '--stdin') flags.stdin = true;
    else if (a === '--help' || a === '-h' || a === 'help') flags.help = true;
    else pos.push(a);
  }
  return { flags, pos };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { data += d; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function main() {
  const { flags, pos } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }

  let cmd = 'verify';
  let rest = pos;
  if (pos[0] === 'verify' || pos[0] === 'verify-text' || pos[0] === 'list' || pos[0] === 'spec' || pos[0] === 'run') {
    cmd = pos[0];
    rest = pos.slice(1);
  } else if (flags.stdin && pos.length === 0) {
    cmd = 'verify';
  }

  const compactJson = (v) => JSON.stringify(v, null, flags.compact ? 0 : 2);

  if (cmd === 'list') {
    const bridge = await getNodeBridge('precompute', ROOT);
    const list = await bridge.listModels({ text: rest.join(' ') || undefined });
    process.stdout.write(compactJson(list) + '\n');
    return;
  }

  if (cmd === 'spec') {
    if (!rest[0]) throw new Error('spec 命令需要 <modelId>');
    const bridge = await getNodeBridge('precompute', ROOT);
    const spec = await bridge.getModelSpec(rest[0]);
    process.stdout.write(compactJson({ ...spec, paramFormatHint: PARAM_FORMAT_HINT }) + '\n');
    return;
  }

  if (cmd === 'run') {
    if (!rest[0] || rest[1] === undefined) throw new Error('run 命令需要 <modelId> <argsJson数组>');
    const args = JSON.parse(rest[1]);
    if (!Array.isArray(args)) throw new Error('run 的第二个参数必须是 JSON 数组');
    const bridge = await getNodeBridge(flags.engine, ROOT);
    const r = await bridge.run(rest[0], args);
    process.stdout.write(compactJson(r) + '\n');
    process.exit(r.status === 'ok' ? 0 : 1);
  }

  if (cmd === 'verify-text') {
    let text = '';
    if (flags.stdin || rest.length === 0) text = await readStdin();
    else text = fs.readFileSync(path.resolve(rest[0]), 'utf8');
    if (!text.trim()) throw new Error('回答文本为空');
    const bridge = await getNodeBridge(flags.engine, ROOT);
    const corpus = loadCorpusBundle(ROOT);
    const corpusResolver = loadNodeCorpusResolver(ROOT);
    const report = await verifyAgentAnswer(text, { bridge, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
    process.stdout.write(compactJson(report) + '\n');
    process.exit(report.overall === 'rejected' ? 1 : 0);
  }

  // cmd === 'verify'
  let rawText = '';
  if (flags.stdin || rest.length === 0) {
    rawText = await readStdin();
  } else {
    rawText = fs.readFileSync(path.resolve(rest[0]), 'utf8');
  }
  if (!rawText.trim()) throw new Error('核验输入为空（请提供 JSON 文件路径或通过 --stdin 输入）');
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    throw new Error(`核验输入不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  const bridge = await getNodeBridge(flags.engine, ROOT);
  const corpus = loadCorpusBundle(ROOT);
  const corpusResolver = loadNodeCorpusResolver(ROOT);
  const report = await verifyClaim(parsed, { bridge, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
  process.stdout.write(compactJson(report) + '\n');
  process.exit(report.overall === 'rejected' ? 1 : 0);
}

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  process.stderr.write(JSON.stringify({ ok: false, error: msg }) + '\n');
  process.exit(2);
});
