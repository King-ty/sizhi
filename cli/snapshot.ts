import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { validateSelfCheckRequest } from '../lib/selfcheck/engine.ts';
import type { SelfCheckReport } from '../lib/selfcheck/types.ts';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import { capture, replay } from '../lib/snapshot/run.ts';
import { openSnapshot, packSnapshot, protect, checkContainer } from '../lib/snapshot/archive.ts';
import { maxArchiveBytes, maxJsonBytes, validHash } from '../lib/snapshot/format.ts';
import { receiptBytes } from '../lib/snapshot/names.ts';
import { requestConfirmation } from '../adapters/node-confirmation.ts';
import { nodeSnapshotHost } from '../adapters/node-snapshot.ts';
import { sha256HexBytes } from '../adapters/node-resource-sources.ts';

const usage = [
  'sizhi snapshot save <论据包.json> [--report 完整报告.json]  在本机终端交互保存',
  'sizhi snapshot request <论据包.json>|--stdin --user-requested [--report-hash SHA256]  仅在用户明确提出时发起，用户在本机网页决定',
  'sizhi snapshot replay <文件> --receipt <独立摘要文件> [--input 原论据包.json] [--current] [--offline]',
  '可用 --sha256 <独立 SHA-256> 代替 --receipt。默认复算原环境。--current 另跑当前版本并分列差异。',
  '没有本机确认时不会写入。密码只能在本机界面输入，请勿交给 Agent、写入参数或环境变量。',
].join('\n');

const reply = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
const terminal = () => Boolean(process.stdin.isTTY && process.stderr.isTTY);
const cancelled = () => new Error('已取消，未保存快照。');

async function ask(question: string, privateInput = false) {
  if (!terminal()) throw new Error('需要本机终端。也可在司直网页使用快照。');
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const output = privateInput ? silent : process.stderr;
  const reader = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  // Never show a secret prompt until the terminal has actually disabled echo.
  if (privateInput && !process.stdin.isRaw) {
    reader.close();
    throw new Error('无法关闭终端回显，请改用本机网页。');
  }
  if (privateInput) process.stderr.write(question);
  const controller = new AbortController();
  const abort = () => controller.abort();
  reader.on('SIGINT', abort);
  reader.on('close', abort);
  const timer = setTimeout(abort, 5 * 60_000);
  try { return await reader.question(privateInput ? '' : question, { signal: controller.signal }); }
  catch { throw cancelled(); }
  finally {
    clearTimeout(timer);
    reader.close();
    if (privateInput) process.stderr.write('\n');
  }
}

function readFile(file: string, max: number) {
  const handle = (() => {
    try { return fs.openSync(file, 'r'); }
    catch { throw new Error('快照、摘要或输入文件无法打开，请检查路径和权限。'); }
  })();
  try {
    const stat = fs.fstatSync(handle);
    if (stat.isFile() && stat.size && stat.size <= max) return fs.readFileSync(handle);
  } catch { throw new Error('无法读取快照、摘要或输入文件。'); }
  finally { fs.closeSync(handle); }
  throw new Error('请提供大小符合限制的非空文件。');
}

async function jsonInput(file: string) {
  const buffers: Uint8Array[] = [];
  if (file === '--stdin') {
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > maxJsonBytes) throw new Error('论据包超过 32 MiB。');
      buffers.push(chunk);
    }
  } else buffers.push(readFile(file, maxJsonBytes));
  try { return parseExactJson(Buffer.concat(buffers).toString('utf8')); }
  catch { throw new Error('输入不是有效的 JSON，或包含重名字段。'); }
}

export async function requestSnapshot(source: ResourceSource, input: unknown, reportHash?: string,
  signal?: AbortSignal, launch?: (url: string) => Promise<boolean>) {
  validateSelfCheckRequest(input);
  if (reportHash !== undefined && !validHash(reportHash)) throw new Error('报告指纹格式无效。');
  const outcome = await requestConfirmation({
    input, reportHash, signal, launch,
    prepare: async (includeCase, signal) => {
      const result = await capture(await nodeSnapshotHost(source), input, { expectedHash: reportHash, includeCase, signal });
      return packSnapshot(result.files);
    },
  });
  return { outcome, ok: outcome === 'download_requested',
    message: outcome === 'download_requested' ? '用户已选择保存，请由用户核对下载及另存的摘要。' : '本次未确认保存，请勿自动重试。' };
}

export function writePair(file: string, bytes: Uint8Array) {
  const hash = sha256HexBytes(bytes);
  const owned: string[] = [];
  try {
    for (const [name, data] of [[file, bytes], [file + '.sha256', receiptBytes(hash)]] as const) {
      const handle = fs.openSync(name, 'wx', 0o600);
      owned.push(name);
      try { fs.writeFileSync(handle, data); fs.fsyncSync(handle); }
      finally { fs.closeSync(handle); }
    }
  } catch {
    for (const name of owned) fs.rmSync(name, { force: true });
    throw new Error('无法独占创建快照及其摘要，请检查目录、权限、可用空间和重名文件。');
  }
  return hash;
}

async function save(source: ResourceSource, input: unknown, expected?: SelfCheckReport) {
  const full = /^y(es)?$/i.test((await ask('默认仅保存运行环境和摘要，需要原输入复算。包含原论据包、卷宗及完整报告？[y/N] ')).trim());
  const encrypted = !/^n(o)?$/i.test((await ask('明文 ZIP 可由文件持有人直接读取。使用密码加密整个文件？[Y/n] ')).trim());
  const suffix = encrypted ? '.sizhi.zip.age' : '.sizhi.zip';
  const name = (await ask('保存到哪个文件？请输入本机路径，不会覆盖已有文件。留空取消。\n')).trim();
  if (!name) throw cancelled();
  const target = path.resolve(name.endsWith(suffix) ? name : name + suffix);
  let password: string | undefined;
  if (encrypted) {
    password = await ask('本机密码（丢失将无法恢复） ', true);
    if (!password.trim() || password !== await ask('再次输入密码 ', true)) throw new Error('密码为空或两次输入不一致。未保存。');
  }
  const decision = await ask(`${full ? '包含原始案件和报告' : '仅环境和摘要'}，${encrypted ? 'age 加密' : '明文'}。
${target}
${target}.sha256
确认保存以上两个文件？[y/N] `);
  if (!/^y(es)?$/i.test(decision.trim())) throw cancelled();
  const host = await nodeSnapshotHost(source);
  const result = await capture(host, input, { includeCase: full, expected });
  const output = await protect(packSnapshot(result.files), password);
  const hash = writePair(target, output);
  reply({ ok: true, scope: result.manifest.scope, sha256: hash, bytes: output.length, message: '快照已保存。请将摘要另行保管。' });
  return 0;
}

export async function runSnapshotCli(args: string[], source: () => ResourceSource) {
  if (args[0] === '--help') { process.stdout.write(usage + '\n'); return 0; }
  const [action, file, ...rest] = args;
  const options = new Map<string, string>();
  const allowed: Record<string, string[]> = {
    request: ['--user-requested', '--report-hash'], save: ['--report'],
    replay: ['--input', '--receipt', '--sha256', '--current'],
  };
  if (!Object.hasOwn(allowed, action) || !file || (file.startsWith('-') && !(file === '--stdin' && action === 'request'))) throw new Error(usage);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!allowed[action].includes(arg) || options.has(arg)) throw new Error(usage);
    const value = ['--user-requested', '--current'].includes(arg) ? 'yes' : rest[++i];
    if (!value || value.startsWith('-')) throw new Error(usage);
    options.set(arg, value);
  }
  if (action === 'request') {
    if (!options.has('--user-requested')) throw new Error(usage);
    const outcome = await requestSnapshot(source(), await jsonInput(file), options.get('--report-hash'));
    reply(outcome);
    return outcome.ok ? 0 : 2;
  }
  if (action === 'save') {
    if (!terminal()) throw new Error('无本机终端确认，未保存。请使用网页或仅在用户明确要求时发起 snapshot request。');
    const report = options.get('--report');
    return save(source(), await jsonInput(file), report ? await jsonInput(report) as SelfCheckReport : undefined);
  }
  if (options.has('--sha256') === options.has('--receipt')) throw new Error(usage);
  const bytes = readFile(file, maxArchiveBytes);
  const receipt = options.get('--sha256') ?? readFile(options.get('--receipt')!, 256).toString('utf8').trim();
  const encrypted = checkContainer(bytes, receipt, sha256HexBytes);
  const password = encrypted ? await ask('本机解密密码 ', true) : undefined;
  const files = await openSnapshot(bytes, receipt, password, sha256HexBytes);
  const host = await nodeSnapshotHost(source());
  const original = options.get('--input');
  const result = await replay(host, files, { input: original ? await jsonInput(original) : undefined, current: options.has('--current') });
  reply({ ok: true, ...result });
  return 'current' in result && !result.current.matching ? 1 : 0;
}
