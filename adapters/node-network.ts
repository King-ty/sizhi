import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import { describeDownload, DownloadPending, type DownloadPrompt, type DownloadRequest, type NetworkMode } from '../lib/resources/network.ts';
import { type Extension, extensions } from '../lib/resources/manifest.ts';

import type { SearchEngineKind } from '../lib/search/types.ts';

export interface Preferences {
  saveReports?: boolean;
  reportLimit?: number;
  network: NetworkMode;
  searchEngine?: SearchEngineKind;
}
export function preferenceFile() {
  const dir = process.env.SIZHI_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME ||
    (process.platform === 'win32' ? process.env.APPDATA : undefined) || path.join(os.homedir(), '.config'), 'sizhi');
  return path.resolve(dir, 'preferences.json');
}

export function readPreferences(): Preferences {
  const file = preferenceFile();
  if (!fs.existsSync(file)) return { network: 'online' };
  return loadPreferences(file);
}

function loadPreferences(file: string): Preferences {
  try {
    const preferences = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!['online', 'offline'].includes(preferences?.network)) throw new Error();
    if (preferences.searchEngine !== undefined && !['scan', 'sqlite-fts5'].includes(preferences.searchEngine)) {
      throw new Error();
    }
    return preferences;
  } catch { throw new Error('无法确认本机联网策略，请检查 sizhi 配置。未联网。'); }
}

// A session must not keep a revoked grant. Scope the cache to the same
// preferences file as its report directory, and never cache failed reads.
export function sessionPreferences(file = preferenceFile()) {
  let cached: { key: string; value: Readonly<Preferences> } | undefined;
  function key() {
    const st = fs.statSync(file, { bigint: true });
    if (!st.isFile()) throw new Error('配置不是普通文件。');
    if (!st.ino || !st.ctimeNs || !st.mtimeNs) return undefined;
    return [st.dev, st.ino, st.mtimeNs, st.ctimeNs, st.size].join('/');
  }
  return (): Readonly<Preferences> | undefined => {
    try {
      const before = key();
      if (before && cached?.key === before) return cached.value;
      cached = undefined;
      const value = Object.freeze(loadPreferences(file));
      if (value.saveReports !== undefined && typeof value.saveReports !== 'boolean') return undefined;
      if (value.reportLimit !== undefined && (!Number.isSafeInteger(value.reportLimit) || value.reportLimit < 1)) return undefined;
      // Do not associate a grant with a different file after an atomic replace.
      if (before !== key()) return undefined;
      if (before) cached = { key: before, value };
      return value;
    } catch {
      cached = undefined;
      return undefined;
    }
  };
}

export function setNetworkMode(network: NetworkMode) {
  if (!['online', 'offline'].includes(network)) throw new Error('network 只支持 online 和 offline。');
  return savePreferences({ ...readPreferences(), network });
}

export function setSearchEngine(searchEngine: SearchEngineKind) {
  if (!['scan', 'sqlite-fts5'].includes(searchEngine)) throw new Error('searchEngine 只支持 scan 和 sqlite-fts5。');
  return savePreferences({ ...readPreferences(), searchEngine });
}

export function setReportPolicy(key: string, value: string) {
  const prefs = readPreferences();
  if (key === 'save-reports' && ['on', 'off'].includes(value)) {
    return savePreferences({ ...prefs, saveReports: value === 'on' });
  }
  if (key === 'report-limit' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))) {
    return savePreferences({ ...prefs, reportLimit: Number(value) });
  }
  throw new Error('save-reports 使用 on 或 off，report-limit 使用正整数。');
}

function savePreferences(next: Preferences) {
  const file = preferenceFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, JSON.stringify(next) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  return next;
}

export function isOffline(once?: boolean) {
  return Boolean(once || process.env.SIZHI_OFFLINE === '1' || readPreferences().network === 'offline');
}

interface Access {
  grant?: string;
  prompt?: DownloadPrompt;
  extensions?: readonly Extension[];
  pending?: DownloadPending;
  taskGrant?: string;
  waiting?: Promise<void>;
  decisions: Map<string, Promise<boolean>>;
}
const context = new AsyncLocalStorage<Access>();

export function withAccess<T>(options: Pick<Access, 'grant' | 'prompt' | 'extensions'>, action: () => T): T {
  return context.run({ ...options, decisions: new Map() }, action);
}

/** Select only the proof component for this analysis. An offline request
 * still needs its own explicit grant. Keep the original scope for other work. */
export async function withProofAccess<T>(action: () => Promise<T>): Promise<T> {
  const parent = context.getStore();
  if (!parent) return withAccess({extensions:['proof']}, action);
  const child: Access = { ...parent, extensions: ['proof'] };
  try { return await context.run(child, action); }
  finally {
    if (child.pending) parent.pending = child.pending;
    if (child.waiting) parent.waiting = child.waiting;
  }
}

/** A download denial belongs to one input. A task-level grant belongs to the invocation. */
export async function withBatchItem<T>(action: () => Promise<T>): Promise<T> {
  const parent = context.getStore();
  if (!parent) return action();
  const child: Access = { grant: parent.grant, prompt: parent.prompt, extensions: parent.extensions,
    taskGrant: parent.taskGrant, decisions: new Map() };
  try { return await context.run(child, action); }
  finally { if (child.taskGrant) parent.taskGrant = child.taskGrant; }
}

export function accessFailure() { return context.getStore()?.pending; }

export async function authorizeResource(req: DownloadRequest, offline: boolean, prompt?: DownloadPrompt) {
  const scope = context.getStore();
  if (extensions.includes(req.component as Extension) && !scope?.extensions?.includes(req.component as Extension)) {
    throw new Error(`未安装 ${req.component} 组件，请先明确选择并安装。`);
  }
  if (!offline) return;
  if (scope?.pending) throw scope.pending;
  const allowed = () => scope?.grant === req.grant || Boolean(req.taskGrant && (req.taskGrant === scope?.grant || req.taskGrant === scope?.taskGrant));
  if (allowed()) return;
  const ask = prompt ?? scope?.prompt;
  const request = async () => {
    await scope?.waiting;
    if (scope?.pending) throw scope.pending;
    if (allowed()) return true;
    const result = await ask?.(req);
    if (result === 'task' && req.taskGrant && scope) scope.taskGrant = req.taskGrant;
    if (result === true || (result === 'task' && req.taskGrant)) return true;
    const pending = new DownloadPending(req, Boolean(ask));
    if (scope) scope.pending = pending;
    throw pending;
  };
  let answer = scope?.decisions.get(req.grant);
  if (!answer) {
    answer = request();
    if (scope) {
      scope.decisions.set(req.grant, answer);
      scope.waiting = answer.then(() => undefined, () => undefined);
    }
  }
  await answer;
}

export function terminalPrompt(): DownloadPrompt | undefined {
  if (!stdin.isTTY || !stderr.isTTY) return undefined;
  return async (req) => {
    const rl = createInterface({ input: stdin, output: stderr });
    try {
      const choice = req.taskGrant ? 'a 本次任务所需的同源基础资源（总量按需，不含扩展） ' : '';
      const answer = (await rl.question(`${describeDownload(req)}\ny 仅此文件 ${choice}N 取消 [N] `)).trim();
      if (req.taskGrant && /^a$/i.test(answer)) return 'task';
      return /^(?:y|yes|是|同意)$/i.test(answer);
    } catch { return false; } finally { rl.close(); }
  };
}

export function parseGrant(args: string[]) {
  const i = args.indexOf('--allow-resource');
  if (i === -1) return { args };
  const grant = args[i + 1];
  if (!/^[0-9a-f]{64}$/.test(grant) || i !== args.lastIndexOf('--allow-resource')) throw new Error('需要一份有效的单次资源授权。');
  return { args: [...args.slice(0, i), ...args.slice(i + 2)], grant };
}
