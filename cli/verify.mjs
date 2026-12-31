#!/usr/bin/env node
// Agent-friendly CLI for model lookup, model execution and selfcheck (论据自证).
// Exit codes: 0 = pass (验证通过); 1 = rejected (打回重写); 2 = bad request / runtime error.

import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { ModelInputError } from '../lib/bridge/schema-validate.ts';
import { accessFailure, parseGrant, terminalPrompt, withAccess } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import fs from 'node:fs';
import { unknownField } from '../lib/bridge/field-names.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getModelSpecUseCase, listModelsUseCase, runModelUseCase, selfCheckUseCase } from '../lib/app/usecases.ts';
import { getNodeBridge, getNodeRuntimeDeps, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.mjs';

const ROOT = REPO_ROOT;
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

const HELP = `司直 sizhi 法律论据自证与模型真值 CLI（纯本地离线，不调用外部大模型）

用法（建议 node --experimental-strip-types，或 npm run verify:claim --）：
  selfcheck <bundle.json> [--engine wasm|native] [--text] [--compact]   论据自证核验（默认命令 verify 同义）
  --stdin                                                               从标准输入读取论据包 JSON
  list [关键词] [--all] [--compact]                                     列出可算上游模型（--all 含暂不可算目录项）
  spec <modelId> [--compact]                                            查看模型参数签名、引文核验标记与口径说明
  run <modelId> <argsJson数组或具名对象> [--engine wasm|native]                   用原版 Lean 模型真算一次（开发者预计算查表另可用 precompute，需 qa-data）
  --offline                                                             优先使用本地文件，缺少必需资源先征求单次授权
  --base-url <url>                                                      从指定公网/静态资源基地址按需拉取 WASM/参数分包并缓存（默认 https://king-ty.github.io/sizhi/）
  --cache-dir <dir>                                                     指定 HTTP 资源缓存目录

自证硬指标（任一不过整体 rejected / 打回重写，退出码 1，附中文 reason 与 help）：
  ① 每条论据原版模型实算输出与声称一致（logic 代入也只使用实算值）；
  ② Lean 连接公式代入各论据实算值求值 == conclusion C，且不得为 undetermined；
  ③ 自动核验模型主法条，能定位时可省略 quotes，缺少主条须补充相应原文，额外引文逐条核对；
  ④ 非 undetermined/null 参数必须附卷宗逐字证据摘录（去空白 ≥6 字，数值须出现在摘录数字中；原话核对仅确认文字在卷宗出现，不等于该事实已在法律上被证明为真）。
全部通过后自动做单项和联合消元，仅依据已重算的组合说明可替代的前提。

退出码：0 = pass（验证通过）；1 = rejected（打回重写，读 checks[].help 或加 --text 看编译器风报告）；2 = 请求格式错误或运行异常。
验证器不做自动重试循环、不调用外部大模型 API；重试由调用方 Agent 自主决定。

参数与逻辑公式格式约定：${PARAM_FORMAT_HINT}
`;

function parseArgs(argv) {
  const flags = { engine: 'wasm', compact: false, stdin: false, help: false, text: false, all: false, offline: false, baseUrl: undefined, cacheDir: undefined };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (['--engine', '--cache-dir', '--base-url'].includes(a) && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
      throw new Error(`${a} 缺少取值`);
    }
    if (a === '--engine') {
      flags.engine = argv[++i];
      if (!['native', 'wasm', 'precompute'].includes(flags.engine)) throw new Error('--engine 须为 wasm、native 或开发者 precompute');
    }
    else if (a === '--base-url') { flags.baseUrl = argv[++i]; }
    else if (a === '--cache-dir') { flags.cacheDir = argv[++i]; }
    else if (a === '--offline') flags.offline = true;
    else if (a === '--compact') flags.compact = true;
    else if (a === '--stdin') flags.stdin = true;
    else if (a === '--text') flags.text = true;
    else if (a === '--all') flags.all = true;
    else if (a === '--help' || a === '-h' || a === 'help') flags.help = true;
    else if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    else if (a.startsWith('-')) throw new Error(unknownField(a, [
      '--engine', '--base-url', '--cache-dir', '--offline', '--compact', '--stdin', '--text', '--all', '--help',
    ]));
    else pos.push(a);
  }
  return { flags, pos };
}

function readStdin(stream = process.stdin) {
  return new Promise((resolve, reject) => {
    let data = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => { data += d; });
    stream.on('end', () => resolve(data));
    stream.on('error', reject);
  });
}

export async function runVerifyCli(argv = process.argv.slice(2), opts = {}) {
  const { flags, pos } = parseArgs(argv);
  const outStream = opts.stdout || process.stdout;
  if (flags.help) {
    outStream.write(HELP);
    return 0;
  }

  let cmd = 'selfcheck';
  let rest = pos;
  if (['selfcheck', 'verify', 'list', 'spec', 'run'].includes(pos[0])) {
    cmd = pos[0];
    rest = pos.slice(1);
  } else if (flags.stdin && pos.length === 0) {
    cmd = 'selfcheck';
  }

  if (flags.engine === 'precompute' && cmd !== 'run') throw new Error('precompute 仅用于开发者 run 查表');
  if (cmd !== 'list' && rest.length > (cmd === 'run' ? 2 : 1)) throw new Error(`${cmd} 多余的位置参数`);
  const compactJson = (v) => JSON.stringify(v, null, flags.compact ? 0 : 2);
  const bridgeOpts = {
    ...(flags.offline ? { offline: true } : {}),
    ...(flags.baseUrl ? { baseUrl: flags.baseUrl } : {}),
    ...(flags.cacheDir ? { cacheDir: flags.cacheDir } : {}),
    ...opts.bridgeOpts,
  };

  if (cmd === 'list') {
    const deps = { bridge: await getNodeBridge('wasm', ROOT, bridgeOpts) };
    const list = await listModelsUseCase(deps, { text: rest.join(' ') || undefined, includeUnsupported: flags.all });
    outStream.write(compactJson(list) + '\n');
    return 0;
  }

  if (cmd === 'spec') {
    if (!rest[0]) throw new Error('spec 命令需要 <modelId>');
    const deps = { bridge: await getNodeBridge('wasm', ROOT, bridgeOpts) };
    const spec = await getModelSpecUseCase(deps, rest[0]);
    outStream.write(compactJson({ ...spec, paramFormatHint: PARAM_FORMAT_HINT }) + '\n');
    return 0;
  }

  if (cmd === 'run') {
    if (!rest[0] || rest[1] === undefined) throw new Error('run 命令需要 <modelId> <argsJson数组或具名对象>');
    const args = parseExactJson(rest[1]);
    const bridge = await getNodeBridge(flags.engine, ROOT, flags.engine === 'wasm' ? bridgeOpts : {});
    const r = await runModelUseCase({ bridge }, rest[0], args);
    outStream.write(compactJson(r) + '\n');
    return r.status === 'ok' ? 0 : 1;
  }

  let rawText = '';
  if (opts.stdinText !== undefined) rawText = opts.stdinText;
  else if (flags.stdin || rest.length === 0) rawText = await readStdin(opts.stdinStream || process.stdin);
  else rawText = fs.readFileSync(path.resolve(rest[0]), 'utf8');

  let parsed;
  try {
    parsed = parseExactJson(rawText);
  } catch (err) {
    const issue = new SelfCheckFailure('input', 'request', [], err instanceof ModelInputError ? err : new Error('自证输入不是合法 JSON'));
    (opts.stderr || process.stderr).write(JSON.stringify(issue) + '\n');
    return 2;
  }

  const modelEngine = flags.engine === 'native' ? 'native' : 'wasm';
  try {
    const load = () => getNodeRuntimeDeps(modelEngine, ROOT, modelEngine === 'wasm' ? bridgeOpts : {});
    const report = await selfCheckUseCase(load, parsed);
    if (flags.text) outStream.write(report.textDiagnostic + '\n');
    else outStream.write(compactJson(report) + '\n');
    return report.overall === 'rejected' ? 1 : 0;
  } catch (error) {
    const pending = pendingDownload(error) ?? accessFailure();
    if (pending) {
      (opts.stderr || process.stderr).write(JSON.stringify(pending.toJSON()) + '\n');
      return 2;
    }
    if (!(error instanceof SelfCheckFailure)) throw error;
    (opts.stderr || process.stderr).write(JSON.stringify(error.toJSON()) + '\n');
    return 2;
  }
}

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { args, grant } = parseGrant(process.argv.slice(2));
  withAccess({ grant, prompt: args.includes('--stdin') ? undefined : terminalPrompt() }, () => runVerifyCli(args)).then((code) => {
    process.exitCode = code;
  }).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(JSON.stringify(pendingDownload(e)?.toJSON() ?? { ok: false, error: msg }) + '\n');
    process.exitCode = 2;
  });
}
