#!/usr/bin/env node
// Agent-friendly CLI for model lookup, model execution and selfcheck (论据自证).
// Exit codes: 0 = pass (验证通过); 1 = rejected (打回重写); 2 = bad request / runtime error.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSelfCheck } from '../lib/selfcheck/engine.ts';
import {
  getNodeBridge, getNodeLogicEval, listCatalogModels, loadCorpusBundle, loadNodeCorpusResolver, PARAM_FORMAT_HINT,
} from './node-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `司直 sizhi 法律论据自证与模型真值 CLI（纯本地离线，不调用外部大模型）

用法（建议 node --experimental-strip-types，或 npm run verify:claim --）：
  selfcheck <bundle.json> [--engine wasm|native] [--text] [--compact]   论据自证核验（默认命令 verify 同义）
  --stdin                                                               从标准输入读取论据包 JSON
  list [关键词] [--all] [--compact]                                     列出可算上游模型（--all 含暂不可算目录项）
  spec <modelId> [--compact]                                            查看模型参数签名、引文核验标记与口径说明
  run <modelId> <argsJson数组> [--engine wasm|native|precompute]         用原版 Lean 模型真算一次

自证硬指标（任一不过整体 rejected / 打回重写，退出码 1，附中文 reason 与 help）：
  ① 每条论据原版模型实算输出与声称一致（logic 代入也只使用实算值）；
  ② Lean 连接公式代入各论据实算值求值结果 == conclusion C，且不得为 undetermined；
  ③ quotes 法条引文逐字命中锁定语料（支持中文 citation 或 lawTitle + article，核对条号与版次）；
  ④ 非 undetermined/null 参数必须附卷宗逐字证据摘录（去空白 ≥6 字，数值须出现在摘录数字中）。
全部通过后自动消元：把参数改为未知重跑模型与公式，区分「无需核对」与「关键前提」（附原话）。

退出码：0 = pass（验证通过）；1 = rejected（打回重写，读 checks[].help 或加 --text 看编译器风报告）；2 = 请求格式错误或运行异常。
验证器不做自动重试循环、不调用外部大模型 API；重试由调用方 Agent 自主决定。

参数与逻辑公式格式约定：${PARAM_FORMAT_HINT}
`;

function parseArgs(argv) {
  const flags = { engine: 'wasm', compact: false, stdin: false, help: false, text: false, all: false };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--engine') { flags.engine = argv[++i] || 'wasm'; }
    else if (a === '--compact') flags.compact = true;
    else if (a === '--stdin') flags.stdin = true;
    else if (a === '--text') flags.text = true;
    else if (a === '--all') flags.all = true;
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

  let cmd = 'selfcheck';
  let rest = pos;
  if (['selfcheck', 'verify', 'list', 'spec', 'run'].includes(pos[0])) {
    cmd = pos[0];
    rest = pos.slice(1);
  } else if (flags.stdin && pos.length === 0) {
    cmd = 'selfcheck';
  }

  const compactJson = (v) => JSON.stringify(v, null, flags.compact ? 0 : 2);

  if (cmd === 'list') {
    const list = await listCatalogModels({ text: rest.join(' ') || undefined, includeUnsupported: flags.all }, ROOT);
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

  let rawText = '';
  if (flags.stdin || rest.length === 0) rawText = await readStdin();
  else rawText = fs.readFileSync(path.resolve(rest[0]), 'utf8');
  if (!rawText.trim()) throw new Error('自证输入为空（请提供 JSON 文件路径或通过 --stdin 输入）');
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    throw new Error(`自证输入不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }

  const modelEngine = flags.engine === 'native' ? 'native' : 'wasm';
  const bridge = await getNodeBridge(modelEngine, ROOT);
  const logicEval = await getNodeLogicEval(modelEngine, ROOT);
  const corpus = loadCorpusBundle(ROOT);
  const corpusResolver = loadNodeCorpusResolver(ROOT);
  const report = await runSelfCheck(parsed, { bridge, logicEval, corpus, corpusResolver, upstreamCommit: corpus.upstreamCommit });
  if (flags.text) process.stdout.write(report.textDiagnostic + '\n');
  else process.stdout.write(compactJson(report) + '\n');
  process.exit(report.overall === 'rejected' ? 1 : 0);
}

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  process.stderr.write(JSON.stringify({ ok: false, error: msg }) + '\n');
  process.exit(2);
});
