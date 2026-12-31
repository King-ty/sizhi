#!/usr/bin/env node
// Public remote client entry for Agents that do NOT want to install the sizhi binary:
// loads runtime resources directly from a static site URL (public Pages or any static mirror) via WASM.

import { parseGrant, terminalPrompt, withAccess } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createNodeRemoteClient } from '../adapters/node-remote-client.ts';
import { DEFAULT_PUBLIC_BASE_URL } from '../lib/bridge/defaults.ts';

export const DEFAULT_BASE_URL = DEFAULT_PUBLIC_BASE_URL;

export async function createSizhiRemoteClient(opts = {}) {
  const baseUrl = opts.baseUrl || process.env.SIZHI_BASE_URL || DEFAULT_PUBLIC_BASE_URL;
  return createNodeRemoteClient({ ...opts, baseUrl });
}

function readStdin(stream = process.stdin) {
  return new Promise((resolve, reject) => {
    let s = '';
    stream.setEncoding('utf8');
    stream.on('data', (c) => { s += c; });
    stream.on('end', () => resolve(s));
    stream.on('error', reject);
  });
}

const HELP = `司直远程客户端（免装本地 exe，直接从静态资源站加载 WASM 原版模型计算）

用法：
  node --experimental-strip-types client/index.mjs <命令> [参数] [--base-url <静态站URL>] [--cache-dir <目录> | --memory] [--offline]

命令：
  list [关键词]                         搜索模型（读 models-index.json）
  spec <modelId>                        读取模型参数 schema 与完整说明原文（按需读 spec-pack）
  run <modelId> <argsJson数组>          原版模型 WASM 真算一次（退出码 0/1）
  selfcheck <bundle.json | --stdin>     论据包四关自证（pass 退出码 0，rejected 退出码 1，请求错误退出码 2）

资源选项：
  --base-url <url>   静态资源站根地址，默认 ${DEFAULT_PUBLIC_BASE_URL}（可用 SIZHI_BASE_URL 环境变量）
  --cache-dir <dir>  磁盘缓存目录（SHA-256 校验、跨进程复用缓存）
  --memory           纯内存缓存 + SHA-256 校验（沙箱无持久盘也能跑；不跨进程复用）
  --offline          仅用本地磁盘缓存离线计算（需配合 --cache-dir，且已联网拉取过一次）
`;

export async function runRemoteCli(argv = process.argv.slice(2), opts = {}) {
  const flags = { baseUrl: opts.baseUrl || process.env.SIZHI_BASE_URL || DEFAULT_PUBLIC_BASE_URL, cacheDir: undefined, offline: false, memory: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base-url') flags.baseUrl = argv[++i] || '';
    else if (a === '--cache-dir') flags.cacheDir = argv[++i];
    else if (a === '--offline') flags.offline = true;
    else if (a === '--memory') flags.memory = true;
    else if (a === '--help' || a === '-h') flags.help = true;
    else pos.push(a);
  }
  const out = opts.stdout || process.stdout;
  if (flags.help || pos.length === 0) { out.write(HELP); return 0; }

  const client = await createSizhiRemoteClient({
    baseUrl: flags.baseUrl,
    cacheDir: flags.cacheDir,
    offline: flags.offline,
    useMemoryCache: flags.memory ? true : (flags.offline || flags.cacheDir ? false : undefined),
  });

  const cmd = pos[0];
  if (cmd === 'list') {
    const list = await client.listModels({ text: pos.slice(1).join(' ') || undefined, limit: 200 });
    out.write(JSON.stringify(list) + '\n');
    return 0;
  }
  if (cmd === 'spec') {
    if (!pos[1]) throw new Error('spec 需要 <modelId>');
    const spec = await client.getModelSpec(pos[1]);
    out.write(JSON.stringify(spec) + '\n');
    return 0;
  }
  if (cmd === 'run') {
    if (!pos[1] || pos[2] === undefined) throw new Error('run 需要 <modelId> <argsJson数组>');
    const args = JSON.parse(pos[2]);
    if (!Array.isArray(args)) throw new Error('run 第二个参数须为 JSON 数组');
    const r = await client.run(pos[1], args);
    out.write(JSON.stringify(r) + '\n');
    return r.status === 'ok' ? 0 : 1;
  }
  if (cmd === 'selfcheck') {
    const raw = pos[1] && pos[1] !== '--stdin' ? fs.readFileSync(path.resolve(pos[1]), 'utf8') : await readStdin(opts.stdin || process.stdin);
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw new Error(`自证输入不是合法 JSON：${e instanceof Error ? e.message : String(e)}`); }
    const rep = await client.selfCheck(parsed);
    out.write(JSON.stringify(rep) + '\n');
    return rep.overall === 'rejected' ? 1 : 0;
  }
  throw new Error(`未知远程客户端命令：${cmd}`);
}

if (!globalThis.__SIZHI_BUNDLED__ && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { args, grant } = parseGrant(process.argv.slice(2));
  withAccess({ grant, prompt: args.includes('--stdin') ? undefined : terminalPrompt() }, () => runRemoteCli(args)).then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(JSON.stringify(pendingDownload(e)?.toJSON() ?? { ok: false, error: e instanceof Error ? e.message : String(e) }) + '\n');
    process.exitCode = 2;
  });
}

export { fileURLToPath };
