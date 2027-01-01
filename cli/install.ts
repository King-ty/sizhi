// `sizhi install` / `sizhi uninstall`: safe, explicit-scope registration of sizhi MCP server & SKILL.md.
// Programmatic installAgentIntegration/uninstallAgentIntegration run synchronously on explicit opts (tests use temp dirs).
// CLI runInstallCli enforces plan preview, interactive confirmation and non-interactive mandatory --yes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EXAMPLE_NAMES, SKILL_DIR_NAME, loadRecords, readReceipt, saveRecords, writeFileAtomic,
  type Receipt, type SharedSkill } from './install-records.ts';
import { REPO_ROOT } from './node-runtime.ts';

const MCP_ENTRY_KEY = 'sizhi';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);
export const AGENT_PRESETS = {
  universal: { label: '通用 Skill', configKey: 'mcpServers', projectConfigRel: [], skillRel: ['.agents', 'skills'] },
  claude: { label: 'Claude（共享 Skill）', configKey: 'mcpServers', projectConfigRel: [], skillRel: ['.claude', 'skills'] },
  'claude-code': { label: 'Claude Code', configKey: 'mcpServers', projectConfigRel: ['.mcp.json'], skillRel: ['.claude', 'skills'] },
  cursor: { label: 'Cursor', configKey: 'mcpServers', projectConfigRel: ['.cursor', 'mcp.json'], skillRel: ['.cursor', 'skills'] },
  'claude-desktop': { label: 'Claude Desktop', configKey: 'mcpServers', projectConfigRel: null, skillRel: ['.claude', 'skills'] },
  vscode: { label: 'VS Code', configKey: 'servers', projectConfigRel: ['.vscode', 'mcp.json'], skillRel: ['.vscode', 'skills'] },
};

export type Action = 'install' | 'uninstall';
type AgentKey = keyof typeof AGENT_PRESETS;
type Scope = 'project' | 'user';
type Config = Record<string, unknown>;
type Candidate = {
  agentKey: AgentKey; agentLabel: string; configPath: string;
  skillTarget?: string; mcpOnly?: boolean;
};

export function describeCandidate(candidate: Candidate) {
  const { agentLabel, skillTarget, configPath, mcpOnly } = candidate;
  if (skillTarget) return agentLabel + ' → ' + skillTarget;
  return agentLabel + (mcpOnly ? ' · MCP' : '') + ' → ' + configPath;
}

type Target = Omit<Candidate, 'agentKey'> & {
  agentKey: AgentKey | null; scope: Scope | 'custom'; scopeLabel: string;
  skillBase: string; presetKey: string; autoPicked?: boolean; shared?: SharedSkill;
};
export interface IntegrationOptions {
  configPath?: string;
  configKey?: string;
  scope?: string;
  agent?: string;
  projectDir?: string;
  homeDir?: string;
  platform?: string;
  processEnv?: NodeJS.ProcessEnv;
  root?: string;
  executablePath?: string;
  args?: string[];
  env?: Record<string, string>;
  skillDir?: string;
  skillContent?: string;
  skillExamples?: Record<string, string | Buffer>;
  skipSkill?: boolean;
  optionalMcp?: boolean;
  withMcp?: boolean;
  overwriteApproved?: boolean;
  adoptExistingMcp?: boolean;
  /** Selected separately in the interactive universal installer. */
  mcpClient?: AgentKey;
  force?: boolean;
  removeModified?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  json?: boolean;
}
export class IntegrationError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly candidates: Candidate[];
  constructor(code: string, message: string, exitCode: number, candidates: Candidate[]) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
    this.candidates = candidates;
  }
}

function classedError(code: string, message: string, exitCode: number, extra?: { candidates: Candidate[] }) {
  return new IntegrationError(code, message, exitCode, extra?.candidates ?? []);
}

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function usageError(message: string) {
  return classedError('SIZHI_USAGE', message, 2);
}

function conflictError(message: string) {
  return classedError('SIZHI_CONFLICT', message, 1);
}

function isPlainObject(v: unknown): v is Config {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (!isPlainObject(v)) throw usageError('配置值不是 JSON 对象。');
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

function sha256Hex(input: string | Buffer) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function fileSha256(filePath: string) {
  return sha256Hex(fs.readFileSync(filePath));
}

function timestampStamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function writeBackupFileUnique(filePath: string, rawContent: string | Buffer) {
  const stamp = timestampStamp();
  let candidate = `${filePath}.sizhi-bak-${stamp}`;
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.sizhi-bak-${stamp}-${n}`;
    n += 1;
  }
  writeFileAtomic(candidate, rawContent);
  return candidate;
}

function formatJsonLike(rawOriginal: string, nextObj: Config) {
  const hadRaw = typeof rawOriginal === 'string' && rawOriginal.trim().length > 0;
  const eol = hadRaw && rawOriginal.includes('\r\n') ? '\r\n' : '\n';
  let indent = '  ';
  let compact = false;
  if (hadRaw) {
    const m = /\r?\n([ \t]+)\S/.exec(rawOriginal);
    if (m) indent = m[1];
    else if (!rawOriginal.trim().includes('\n')) compact = true;
  }
  let text = compact ? JSON.stringify(nextObj) : JSON.stringify(nextObj, null, indent);
  if (eol !== '\n') text = text.replace(/\n/g, eol);
  if (!hadRaw || /\r?\n$/.test(rawOriginal)) text += eol;
  return text;
}

function userConfigPathFor(agentKey: AgentKey, homeDir: string, platform: string, procEnv: NodeJS.ProcessEnv) {
  if (agentKey === 'claude-code') return path.join(homeDir, '.claude.json');
  if (agentKey === 'cursor') return path.join(homeDir, '.cursor', 'mcp.json');
  const roaming = procEnv.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
  const xdg = procEnv.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  if (agentKey === 'vscode') {
    if (platform === 'win32') return path.join(roaming, 'Code', 'User', 'mcp.json');
    if (platform === 'darwin') return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
    return path.join(xdg, 'Code', 'User', 'mcp.json');
  }
  if (agentKey === 'claude-desktop') {
    if (platform === 'win32') return path.join(roaming, 'Claude', 'claude_desktop_config.json');
    if (platform === 'darwin') return path.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    return path.join(xdg, 'Claude', 'claude_desktop_config.json');
  }
  throw usageError(`未知 --agent：${agentKey}`);
}

function buildPresetTarget(agentKey: AgentKey, scope: Scope, opts: IntegrationOptions): Target & Candidate {
  const preset = AGENT_PRESETS[agentKey];
  if (!preset) throw usageError(`未知 --agent：${agentKey}（支持 ${Object.keys(AGENT_PRESETS).join('/')}）`);
  const homeDir = path.resolve(opts.homeDir || process.env.SIZHI_INSTALL_HOME || os.homedir());
  const projectDir = path.resolve(opts.projectDir || process.cwd());
  if (scope === 'project' && !preset.projectConfigRel) {
    throw usageError(`${preset.label} 不支持项目级 MCP 配置（不支持 --scope project）。请改用 --scope user（全局用户级）或 --config 指定配置文件路径。`);
  }
  const clientConfig = (key: AgentKey) =>
    userConfigPathFor(key, homeDir, opts.platform || process.platform, opts.processEnv || process.env);
  const skillRootBase = scope === 'user' ? homeDir : projectDir;
  const skillBase = opts.skillDir ? path.resolve(opts.skillDir) : path.join(skillRootBase, ...preset.skillRel);
  const skillOnly = agentKey === 'claude' || agentKey === 'universal';
  const configPath = skillOnly ? path.join(skillBase, SKILL_DIR_NAME)
    : scope === 'project' && preset.projectConfigRel ? path.join(projectDir, ...preset.projectConfigRel) : clientConfig(agentKey);
  const shared = agentKey === 'universal' ? { skillOnly: true, legacyConfigs: [] }
    : skillOnly || agentKey === 'claude-code' || agentKey === 'claude-desktop'
    ? { skillOnly, legacyConfigs: scope === 'project' ? [path.join(projectDir, '.mcp.json')]
      : [clientConfig('claude-code'), clientConfig('claude-desktop')] } : undefined;
  return {
    configPath, shared,
    skillBase,
    presetKey: opts.configKey || preset.configKey,
    scope,
    scopeLabel: scope === 'user' ? '全局用户级 (user)' : `项目级 (project，目录 ${projectDir})`,
    agentKey,
    agentLabel: preset.label,
  };
}

function validateAgentOpt(agent?: string): asserts agent is AgentKey | 'auto' | undefined {
  if (!agent || agent === 'auto') return;
  if (!Object.hasOwn(AGENT_PRESETS, agent)) {
    throw usageError(`未知 --agent：${agent}（支持 ${Object.keys(AGENT_PRESETS).join('/')} 或 auto）`);
  }
}

type PresetTarget = Target & Candidate;

// Only probe the selected scope and known receipt paths. Never walk the
// user's directories or let a copied record redirect an automatic operation.
function recordedTargets(candidates: PresetTarget[], opts: IntegrationOptions) {
  const selected = new Map<string, PresetTarget>();
  let requiresSkillDir = false;
  for (const target of candidates) {
    const { receipt } = readReceipt(target.configPath);
    if (!receipt || receipt.tool !== 'sizhi' || receipt.configPath !== target.configPath) continue;
    if (!opts.skipSkill && receipt.skillDir && Object.keys(receipt.skillFiles).length
      && path.resolve(receipt.skillDir) !== path.join(target.skillBase, SKILL_DIR_NAME)) {
      // Do not follow an unexpected path or turn a custom install into a second copy.
      requiresSkillDir = true;
      continue;
    }
    if (!target.shared?.skillOnly && isPlainObject(receipt.serverEntry)
      && receipt.serverEntrySha256 === sha256Hex(canonical(receipt.serverEntry))) {
      // A client record for an independent MCP must never select a second
      // component, even when that component shares the client name.
      selected.set('mcp:' + target.configPath, {
        ...target, mcpOnly: !!target.shared || !receipt.skillDir || !Object.keys(receipt.skillFiles).length,
      });
      if (!target.shared) continue;
    }
    if (opts.skipSkill || !receipt.skillDir || !Object.keys(receipt.skillFiles).length) continue;
    const dir = path.resolve(receipt.skillDir);
    // Old Code/Desktop receipts and the shared Claude receipt denote one Skill.
    const owner = target.shared ? candidates.find(t => t.shared?.skillOnly && t.configPath === dir) : target;
    if (owner) selected.set('skill:' + dir, { ...owner, skillTarget: dir });
  }
  if (!selected.size && requiresSkillDir) {
    throw usageError('发现非标准 Skill 目录的安装记录，请用 --skill-dir 指定原目录或用 --agent 选择目标。');
  }
  return [...selected.values()];
}

export function isUniversalAlias(agent?: string) {
  return agent === 'codex' || agent === 'kimi-code' || agent === 'kimi';
}

function universalTarget(scope: Scope, opts: IntegrationOptions): PresetTarget {
  const skill = buildPresetTarget('universal', scope, opts);
  if (!opts.withMcp && !opts.skipSkill) return skill;
  const clients = (['claude-code', 'cursor', 'claude-desktop', 'vscode'] as const)
    .filter(key => scope === 'user' || AGENT_PRESETS[key].projectConfigRel !== null)
    .map(key => buildPresetTarget(key, scope, opts));
  const client = clients.find(candidate => candidate.agentKey === opts.mcpClient);
  if (!client) throw classedError('SIZHI_MCP_CLIENT',
    'MCP 需单独选择客户端。脚本请用 --agent 指定客户端，只注册 MCP 可加 --no-skill。', 1,
    { candidates: clients });
  if (opts.skipSkill) return client;
  if (readReceipt(client.configPath).receipt?.skillDir) {
    throw usageError('这个客户端已有专用安装，请使用原目标升级，或用 --no-skill 单独管理 MCP。');
  }
  return { ...client, agentLabel: '通用 Skill + ' + client.agentLabel, skillBase: skill.skillBase,
    shared: { skillOnly: false, legacyConfigs: [] } };
}

export function resolveSingleTarget(opts: IntegrationOptions, action: Action): Target {
  if (isUniversalAlias(opts.agent)) {
    if (opts.withMcp || opts.skipSkill || opts.configPath) {
      throw usageError('此名称仅用于通用 Skill。该客户端的 MCP 请按客户端说明单独配置。');
    }
    return resolveSingleTarget({ ...opts, agent: 'universal' }, action);
  }
  validateAgentOpt(opts.agent);
  if (opts.configPath && opts.scope) {
    throw usageError('--config 与 --scope 不能同时指定，请二选一');
  }
  if (opts.scope !== undefined && opts.scope !== 'user' && opts.scope !== 'project') {
    throw usageError(`非法 --scope：${opts.scope}（仅支持 user 或 project）`);
  }

  if (opts.configPath) {
    const configPath = path.resolve(opts.configPath);
    const skillBase = opts.skillDir ? path.resolve(opts.skillDir) : path.join(path.dirname(configPath), 'sizhi-skills');
    const presetKey = opts.configKey
      || (opts.agent && opts.agent !== 'auto' ? AGENT_PRESETS[opts.agent].configKey : '')
      || '';
    const agentLabel = opts.agent && opts.agent !== 'auto' ? AGENT_PRESETS[opts.agent].label : (action === 'install' ? '自定义配置目标' : '按路径指定的目标');
    return {
      configPath,
      skillBase,
      presetKey,
      scope: 'custom',
      scopeLabel: '显式配置文件路径 (--config)',
      agentKey: opts.agent && opts.agent !== 'auto' ? opts.agent : null,
      agentLabel,
    };
  }

  if (!opts.scope) {
    throw classedError(
      'SIZHI_SCOPE_REQUIRED',
      `未指定目标范围：请传 --scope user（全局）或 --scope project（项目级，可配 --project-dir），或直接传 --config <配置文件路径>（${action} 不会默认写入全局配置）`,
      2,
    );
  }

  const agent = opts.agent || 'auto';
  if (agent === 'universal') return universalTarget(opts.scope, opts);
  if (agent === 'claude-desktop' && opts.scope === 'project' && !opts.withMcp && !opts.skipSkill
    && (action === 'uninstall' || opts.optionalMcp)) return buildPresetTarget('claude', opts.scope, opts);
  if (agent === 'claude' && (opts.withMcp || opts.skipSkill)) {
    const code = buildPresetTarget('claude-code', opts.scope, opts);
    if (opts.scope === 'project') return code;
    throw classedError('SIZHI_AMBIGUOUS_AGENT',
      'Claude 的 MCP 需要指定客户端，请用 --agent claude-code 或 --agent claude-desktop。', 1,
      { candidates: [code, buildPresetTarget('claude-desktop', opts.scope, opts)] });
  }
  if (agent !== 'auto') {
    return buildPresetTarget(agent, opts.scope, opts);
  }

  const scope = opts.scope;
  const candidates = Object.keys(AGENT_PRESETS)
    .filter((key): key is AgentKey => Object.hasOwn(AGENT_PRESETS, key))
    .filter(k => !(opts.scope === 'project' && k === 'claude-desktop'))
    .map((k) => buildPresetTarget(k, scope, opts));
  const recorded = recordedTargets(candidates, opts);
  // An MCP config on its own says nothing about the preferred Skill location.
  if (!recorded.length && action === 'install' && opts.optionalMcp) {
    return universalTarget(scope, opts);
  }
  const existing = recorded.length ? recorded
    : candidates.filter(t => !t.shared?.skillOnly && fs.existsSync(t.configPath));
  if (existing.length === 1) {
    const target = existing[0];
    if (target.shared?.skillOnly && opts.withMcp) {
      return resolveSingleTarget({ ...opts, agent: target.agentKey }, action);
    }
    return { ...target, autoPicked: true };
  }
  if (existing.length > 1) {
    const lines = existing.map((t, i) => `  ${i + 1}) ${describeCandidate(t)}`).join('\n');
    throw classedError(
      'SIZHI_AMBIGUOUS_AGENT',
      `--agent auto 检测到多个已存在的 ${opts.scope === 'user' ? '全局' : '项目级'}${recorded.length ? '安装目标' : '配置文件'}，拒绝擅自多选/批量写入：\n${lines}\n请用 --agent <${Object.keys(AGENT_PRESETS).join('|')}> 明确指定其中一个`,
      1,
      { candidates: existing },
    );
  }
  throw classedError(
    'SIZHI_NO_AGENT_FOUND',
    `在当前 ${opts.scope === 'user' ? '全局用户级' : '项目级'}范围内没有找到有效安装记录或 Agent 配置文件（auto 模式不擅自新建任何配置）。请显式传 --agent <universal|claude|claude-code|cursor|claude-desktop|vscode> 指定目标，或传 --config 指定配置文件路径`,
    1,
  );
}

function readConfigFileSafe(configPath: string): { existed: boolean; raw: string; obj: Config } {
  if (!fs.existsSync(configPath)) return { existed: false, raw: '', obj: {} };
  const raw = fs.readFileSync(configPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) return { existed: true, raw, obj: {} };
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw classedError('SIZHI_CONFIG_INVALID', `目标 MCP 配置为非法 JSON，已拒绝改动（未做任何写入）：${configPath} — ${messageOf(e)}`, 2);
  }
  if (!isPlainObject(obj)) {
    throw classedError('SIZHI_CONFIG_INVALID', `目标 MCP 配置顶层必须是 JSON 对象，已拒绝改动：${configPath}`, 2);
  }
  return { existed: true, raw, obj };
}

function resolveConfigKey(opts: IntegrationOptions, target: Target, existing: Config, prevReceipt: Receipt | null) {
  if (opts.configKey) return opts.configKey;
  if (prevReceipt && prevReceipt.configKey) return prevReceipt.configKey;
  if (target.presetKey) return target.presetKey;
  if (isPlainObject(existing.servers) && !isPlainObject(existing.mcpServers)) return 'servers';
  return 'mcpServers';
}

function resolveDefaultExecutable(opts: IntegrationOptions) {
  const raw = opts.executablePath || process.env.SIZHI_EXECUTABLE || (IS_BUNDLED ? process.execPath : '');
  if (!raw) {
    throw usageError('开发模式下运行 install 请显式传入 --executable <可执行文件路径>（正式打包二进制会自动使用自身路径）');
  }
  const abs = path.resolve(raw);
  if (!path.isAbsolute(abs)) throw usageError(`executable 必须为绝对路径：${raw}`);
  return abs;
}

function resolveSkillText(opts: IntegrationOptions) {
  if (typeof opts.skillContent === 'string') return opts.skillContent;
  if (typeof globalThis.__SIZHI_EMBEDDED_SKILL_MD__ === 'string' && globalThis.__SIZHI_EMBEDDED_SKILL_MD__.length > 0) {
    return globalThis.__SIZHI_EMBEDDED_SKILL_MD__;
  }
  const p = path.join(opts.root || REPO_ROOT, 'skills', SKILL_DIR_NAME, 'SKILL.md');
  if (!fs.existsSync(p)) throw conflictError(`找不到内置 Skill 文件：${p}`);
  return fs.readFileSync(p, 'utf8');
}

function resolveSkillExampleBuffers(opts: IntegrationOptions) {
  const out: Record<string, Buffer> = {};
  const embedded = globalThis.__SIZHI_EMBEDDED_SKILL_EXAMPLES__;
  const useEmbedded = !opts.skillExamples && embedded && typeof embedded === 'object';
  for (const name of EXAMPLE_NAMES) {
    let content = null;
    if (opts.skillExamples && opts.skillExamples[name] !== undefined) {
      content = opts.skillExamples[name];
    } else if (useEmbedded && embedded[name] !== undefined) {
      content = embedded[name];
    } else {
      const p = path.join(opts.root || REPO_ROOT, 'skills', SKILL_DIR_NAME, 'examples', name);
      if (fs.existsSync(p)) content = fs.readFileSync(p);
    }
    if (content === null || content === undefined) {
      throw conflictError(`Skill 示例文件缺失（fail-closed，拒绝安装不完整的 Skill）：${name}`);
    }
    out[name] = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  }
  return out;
}

export function planInstall(opts: IntegrationOptions = {}) {
  const target = resolveSingleTarget(opts, 'install');
  const records = loadRecords(target, opts.skillDir);
  const { receipt, warning: receiptWarning } = records;
  const register = !target.shared?.skillOnly
    && (!opts.optionalMcp || !!opts.withMcp || !!opts.skipSkill || !!receipt?.serverEntrySha256);
  const executable = register ? resolveDefaultExecutable(opts) : '';
  const args = Array.isArray(opts.args) ? opts.args.slice() : ['mcp'];
  const skipSkill = Boolean(opts.skipSkill || target.mcpOnly || (opts.optionalMcp && receipt?.serverEntrySha256 && !receipt.skillDir && !opts.withMcp));
  const serverEntry = opts.env ? { command: executable, args, env: opts.env } : { command: executable, args };
  const serverEntrySha256 = sha256Hex(canonical(serverEntry));

  const { existed, raw, obj } = register ? readConfigFileSafe(target.configPath) : { existed: false, raw: '', obj: {} as Config };

  const configKey = resolveConfigKey(opts, target, obj, receipt);
  const prev = obj[configKey];
  if (prev !== undefined && !isPlainObject(prev)) {
    throw classedError('SIZHI_CONFIG_INVALID', '目标配置组不是 JSON 对象，已保留原文件。', 2);
  }
  const curGroup = prev ?? {};
  const existingEntry = curGroup[MCP_ENTRY_KEY];

  let entryAction = register ? 'add' : 'skip';
  let entryConflictReason = '';
  if (existingEntry !== undefined) {
    if (canonical(existingEntry) === canonical(serverEntry)) {
      const owned = receipt?.configKey === configKey && receipt.serverEntrySha256 === serverEntrySha256;
      entryAction = owned ? 'unchanged' : opts.adoptExistingMcp ? 'adopt-existing' : 'keep-external';
    } else if (
      receipt
      && receipt.configKey === configKey
      && typeof receipt.serverEntrySha256 === 'string'
      && sha256Hex(canonical(existingEntry)) === receipt.serverEntrySha256
    ) {
      entryAction = 'update-owned';
    } else {
      entryAction = 'overwrite-conflict';
      entryConflictReason = receipt
        ? `配置中的 ${configKey}.sizhi 条目在安装后被修改过（与安装记录不一致）`
        : `配置中已存在非本工具当前安装记录管理的 ${configKey}.sizhi 同名条目`;
    }
  }

  const next = { ...obj, [configKey]: { ...curGroup, [MCP_ENTRY_KEY]: serverEntry } };
  const nextRaw = existed ? formatJsonLike(raw, next) : JSON.stringify(next, null, 2) + '\n';
  // Identical JSON values do not authorize rewriting the user's formatting,
  // even when the user chooses to transfer management to this installer.
  const configChanged = register && ['add', 'update-owned', 'overwrite-conflict'].includes(entryAction);

  const skillDir = records.skillDir;
  const skillItems = [];
  if (!skipSkill) {
    const filesToWrite: Array<{ rel: string; content: Buffer }> = [
      { rel: 'SKILL.md', content: Buffer.from(resolveSkillText(opts), 'utf8') },
    ];
    const examples = resolveSkillExampleBuffers(opts);
    for (const name of EXAMPLE_NAMES) {
      filesToWrite.push({ rel: `examples/${name}`, content: examples[name] });
    }

    for (const f of filesToWrite) {
      const absPath = path.join(skillDir, ...f.rel.split('/'));
      const fileHash = sha256Hex(f.content);
      const existsOnDisk = fs.existsSync(absPath);
      let action = 'create';
      if (existsOnDisk) {
        const curHash = fileSha256(absPath);
        if (curHash === fileHash) action = 'unchanged';
        else if (receipt && receipt.skillFiles && receipt.skillFiles[f.rel] === curHash) action = 'update-owned';
        else action = 'overwrite-conflict';
      }
      skillItems.push({ rel: f.rel, path: absPath, content: f.content, sha256: fileHash, existsOnDisk, action });
    }
  }

  const conflicts = [];
  if (entryAction === 'overwrite-conflict') conflicts.push(`配置条目冲突：${entryConflictReason}（位置 ${target.configPath} 的 ${configKey}.sizhi）`);
  for (const s of skillItems) {
    if (s.action === 'overwrite-conflict') conflicts.push(`Skill 文件已存在且与安装记录不符或未被本工具登记：${s.path}`);
  }

  const createdConfigFile = register && !['adopt-existing', 'keep-external'].includes(entryAction)
    && (receipt?.serverEntrySha256 ? Boolean(receipt.createdConfigFile) : !existed);
  return {
    ok: true,
    action: 'install' as const,
    plan: true,
    target: {
      configPath: target.configPath,
      skillDir: skipSkill ? null : skillDir,
      skillBase: target.skillBase,
      configKey,
      scopeLabel: target.scopeLabel,
      agentLabel: target.agentLabel,
      autoPicked: Boolean(target.autoPicked),
    },
    scopeLabel: target.scopeLabel,
    agentLabel: target.agentLabel,
    configPath: target.configPath,
    skillDir: skipSkill ? null : skillDir,
    configKey,
    command: executable,
    args,
    serverEntry,
    serverEntrySha256,
    records,
    receiptPath: records.skillPath && !register ? records.skillPath : records.clientPath,
    receiptFound: Boolean(receipt),
    previousSkillDir: receipt?.skillDir ?? null,
    previousSkillFiles: receipt?.skillFiles ?? {},
    receiptWarning,
    hasExistingConfig: existed,
    createdConfigFile,
    configChanged,
    rawBefore: existed ? raw : null,
    nextRaw,
    existingEntry,
    existingCommand: isPlainObject(existingEntry) ? existingEntry.command : undefined,
    entryAction,
    entryConflictReason,
    skillItems,
    skipSkill,
    conflicts,
    hasConflicts: conflicts.length > 0,
  };
}

export function installAgentIntegration(opts: IntegrationOptions = {}) {
  const p = planInstall(opts);
  const allowOverwrite = Boolean(opts.force || opts.overwriteApproved);
  if (p.hasConflicts && !allowOverwrite) {
    throw conflictError(`安装被安全保护拒绝（未做任何写入）：\n${p.conflicts.map((c) => `  - ${c}`).join('\n')}\n如确认覆盖，请先备份或在交互提示中确认，非交互环境显式加 --force`);
  }

  const backups = [];
  if (p.hasExistingConfig && p.configChanged && p.rawBefore !== null) {
    backups.push(writeBackupFileUnique(p.configPath, p.rawBefore));
  }

  const installedSkillHashes: Record<string, string> = {};
  const skillBackups = [];
  if (!p.skipSkill) {
    for (const s of p.skillItems) {
      if (s.action === 'overwrite-conflict' && s.existsOnDisk) {
        const bak = writeBackupFileUnique(s.path, fs.readFileSync(s.path));
        skillBackups.push(bak);
        backups.push(bak);
      }
      if (s.action !== 'unchanged') writeFileAtomic(s.path, s.content);
      installedSkillHashes[s.rel] = s.sha256;
    }
  }

  if (p.configChanged) writeFileAtomic(p.configPath, p.nextRaw);

  const managesMcp = !['skip', 'keep-external'].includes(p.entryAction);
  const receipt: Receipt = {
    version: 1,
    tool: 'sizhi',
    configPath: p.configPath,
    configKey: p.configKey,
    serverEntry: managesMcp ? p.serverEntry : null,
    serverEntrySha256: managesMcp ? p.serverEntrySha256 : '',
    skillDir: p.skipSkill ? p.previousSkillDir : p.skillDir,
    skillFiles: p.skipSkill ? p.previousSkillFiles : installedSkillHashes,
    createdConfigFile: p.createdConfigFile,
    installedAt: new Date().toISOString(),
  };
  saveRecords(p.records, receipt, !p.skipSkill);

  const notes = [];
  if (p.receiptWarning) notes.push(p.receiptWarning);
  if (p.entryAction === 'keep-external') notes.push('已保留手工配置的 MCP。后续默认升级和卸载不会改动它。');
  if (p.entryAction === 'adopt-existing') notes.push('已按确认接管相同的 MCP 条目，后续可随司直升级和卸载。');
  if (p.entryAction === 'update-owned') notes.push(`已更新已有安装记录对应的 sizhi 条目（command 由 ${JSON.stringify(p.existingCommand)} 更新为 ${JSON.stringify(p.command)}）`);
  if (allowOverwrite && p.hasConflicts) notes.push('已按 --force/用户确认覆盖原有冲突项（被覆盖文件已做时间戳备份）');

  const item = {
    ok: true,
    action: 'install' as const,
    configPath: p.records.skillOnly ? null : p.configPath,
    configKey: p.configKey,
    command: p.command,
    args: p.args,
    scopeLabel: p.scopeLabel,
    agentLabel: p.agentLabel,
    skillDir: p.skillDir,
    skillFiles: p.skillItems.map(item => item.path),
    backupPaths: backups,
    backups,
    receiptPath: managesMcp ? p.receiptPath : receipt.skillDir ? p.records.skillPath ?? p.receiptPath : null,
    managesMcp,
    skillReceiptPath: p.records.skillPath,
    configChanged: p.configChanged,
    changed: p.entryAction === 'adopt-existing' || p.configChanged || p.skillItems.some((s) => s.action !== 'unchanged'),
    notes,
  };
  return { ...item, results: [item] };
}

export function planUninstall(opts: IntegrationOptions = {}) {
  const target = resolveSingleTarget(opts, 'uninstall');
  const records = loadRecords(target, opts.skillDir);
  const { receipt, warning: receiptWarning } = records;
  // A concrete Claude client with a registered MCP owns only that MCP.
  // With no registration its old name remains an alias of the shared Skill.
  const skipSkill = opts.skipSkill || target.mcpOnly
    || (!!receipt?.serverEntrySha256 && (!!target.shared || !receipt.skillDir || !Object.keys(receipt.skillFiles).length));
  const onlySkill = target.shared?.skillOnly || (receipt?.serverEntry === null && !receipt.serverEntrySha256);
  const { existed, raw, obj } = onlySkill
    ? { existed: false, raw: '', obj: {} as Config } : readConfigFileSafe(target.configPath);
  const configKey = opts.configKey || (receipt && receipt.configKey) || target.presetKey || (isPlainObject(obj.servers) && !isPlainObject(obj.mcpServers) ? 'servers' : 'mcpServers');
  const group = isPlainObject(obj[configKey]) ? obj[configKey] : {};
  const currentEntry = group[MCP_ENTRY_KEY];

  let entryState = 'absent';
  if (currentEntry !== undefined) {
    const ownedUnmodified = Boolean(
      receipt
      && receipt.configKey === configKey
      && typeof receipt.serverEntrySha256 === 'string'
      && sha256Hex(canonical(currentEntry)) === receipt.serverEntrySha256,
    );
    entryState = ownedUnmodified ? 'unmodified-owned' : 'modified-or-untracked';
  }

  const skillDir = records.skillDir;
  const skillRelCandidates = ['SKILL.md', ...EXAMPLE_NAMES.map((n) => `examples/${n}`)];
  const skillFilesPlan = [];
  if (!skipSkill) {
    for (const rel of skillRelCandidates) {
      const p = path.join(skillDir, ...rel.split('/'));
      const onDisk = fs.existsSync(p);
      const trackedHash = receipt && receipt.skillFiles && typeof receipt.skillFiles[rel] === 'string' ? receipt.skillFiles[rel] : null;
      let state = 'absent';
      if (onDisk) {
        if (trackedHash) {
          state = fileSha256(p) === trackedHash ? 'unmodified-owned' : 'modified-or-untracked';
        } else {
          state = 'modified-or-untracked';
        }
      }
      skillFilesPlan.push({ rel, path: p, onDisk, tracked: Boolean(trackedHash), state });
    }
  }

  const modifiedCandidates = [];
  if (entryState === 'modified-or-untracked') {
    modifiedCandidates.push({ kind: 'config', label: `配置条目 ${configKey}.sizhi`, detail: target.configPath });
  }
  for (const s of skillFilesPlan) {
    if (s.state === 'modified-or-untracked') {
      modifiedCandidates.push({ kind: 'skill', label: `Skill 文件 ${s.rel}`, detail: s.path });
    }
  }

  return {
    ok: true,
    action: 'uninstall' as const,
    plan: true,
    target: {
      configPath: target.configPath,
      skillDir: skipSkill ? null : skillDir,
      skillBase: target.skillBase,
      configKey,
      scopeLabel: target.scopeLabel,
      agentLabel: target.agentLabel,
    },
    scopeLabel: target.scopeLabel,
    agentLabel: target.agentLabel,
    configPath: target.configPath,
    skillDir: skipSkill ? null : skillDir,
    configKey,
    configExisted: existed,
    rawBefore: existed ? raw : null,
    objBefore: obj,
    entryPresent: currentEntry !== undefined,
    entryState,
    skillFilesPlan,
    hasReceipt: Boolean(receipt),
    records,
    receiptPath: records.skillPath && !skipSkill ? records.skillPath : records.clientPath,
    receiptWarning,
    receiptCreatedConfigFile: receipt ? Boolean(receipt.createdConfigFile) : null,
    receipt,
    modifiedCandidates,
  };
}

export function uninstallAgentIntegration(opts: IntegrationOptions = {}) {
  const p = planUninstall(opts);
  const clearModified = Boolean(opts.force || opts.removeModified);

  const removedFiles = [];
  const keptItems = [];
  const clearedItems = [];

  const next = { ...p.objBefore };
  let entryRemoved = false;
  if (p.entryPresent) {
    if (p.entryState === 'unmodified-owned' || clearModified) {
      const current = next[p.configKey];
      if (!isPlainObject(current)) throw conflictError('目标配置组格式已变化，已取消卸载。');
      const group = { ...current };
      delete group[MCP_ENTRY_KEY];
      if (Object.keys(group).length === 0) delete next[p.configKey];
      else next[p.configKey] = group;
      entryRemoved = true;
      if (p.entryState !== 'unmodified-owned') {
        clearedItems.push(`配置条目 ${p.configKey}.${MCP_ENTRY_KEY}（${p.configPath}）`);
      }
    } else {
      keptItems.push({
        kind: 'config',
        label: `配置条目 ${p.configKey}.${MCP_ENTRY_KEY}`,
        path: p.configPath,
        reason: '该条目在安装后被修改或缺少匹配的安装记录，按默认「保留」档保留',
      });
    }
  }

  if (p.skillDir) {
    for (const s of p.skillFilesPlan) {
      if (!s.onDisk) continue;
      if (s.state === 'unmodified-owned' || clearModified) {
        fs.rmSync(s.path, { force: true });
        removedFiles.push(s.path);
        if (s.state !== 'unmodified-owned') clearedItems.push(`Skill 文件 ${s.rel}（${s.path}）`);
      } else {
        keptItems.push({
          kind: 'skill',
          label: `Skill 文件 ${s.rel}`,
          path: s.path,
          reason: '文件在安装后被修改或缺少安装记录，按默认「保留」档保留',
        });
      }
    }
    for (const dir of [path.join(p.skillDir, 'examples'), p.skillDir]) {
      try { fs.rmdirSync(dir); } catch { /* non-empty left intact */ }
    }
  }

  let deletedConfigFile = false;
  let configChanged = false;
  if (entryRemoved && p.configExisted) {
    configChanged = true;
    const nextRawFormatted = formatJsonLike(p.rawBefore || '', next);
    if (p.receiptCreatedConfigFile === true && Object.keys(next).length === 0) {
      fs.rmSync(p.configPath, { force: true });
      deletedConfigFile = true;
    } else {
      writeFileAtomic(p.configPath, nextRawFormatted);
    }
  }

  if (p.receipt) {
    const remainingSkillFiles: Record<string, string> = {};
    if (p.receipt.skillFiles && typeof p.receipt.skillFiles === 'object') {
      for (const [rel, h] of Object.entries(p.receipt.skillFiles)) {
        const absP = path.join(p.records.skillDir, ...rel.split('/'));
        if (fs.existsSync(absP)) remainingSkillFiles[rel] = h;
      }
    }
    saveRecords(p.records, {
      ...p.receipt,
      serverEntry: entryRemoved || !p.entryPresent ? null : p.receipt.serverEntry,
      serverEntrySha256: entryRemoved || !p.entryPresent ? '' : p.receipt.serverEntrySha256,
      skillFiles: remainingSkillFiles,
    }, !!p.skillDir);
  }

  const notes = [];
  if (p.receiptWarning) notes.push(p.receiptWarning);
  if (p.records.skillPath && !p.skillDir && p.receipt?.skillDir) {
    notes.push('共享 Skill 保留。如需移除，请单独卸载 --agent claude。');
  }
  if (!p.hasReceipt) {
    notes.push('未找到新版安装记录文件：无记录匹配的现有 sizhi 项按「对不上」处理，默认保留，确认要清除可加 --force 重跑（非交互需同时加 --yes）');
  }
  if (keptItems.length > 0) {
    notes.push(`有 ${keptItems.length} 项按「保留」档未删除（见 keptItems）；如需连它们一起清除，请备份后重跑并加 --force（非交互同时加 --yes）`);
  }

  const item = {
    ok: true,
    action: 'uninstall' as const,
    configPath: p.records.skillOnly ? null : p.configPath,
    configKey: p.configKey,
    scopeLabel: p.scopeLabel,
    agentLabel: p.agentLabel,
    removed: entryRemoved || removedFiles.length > 0,
    removedEntry: entryRemoved,
    removedFiles,
    clearedItems,
    keptItems,
    keptCount: keptItems.length,
    deletedConfigFile,
    configChanged,
    receiptPath: p.receiptPath,
    skillReceiptPath: p.records.skillPath,
    notes,
  };
  return { ...item, results: [item] };
}
