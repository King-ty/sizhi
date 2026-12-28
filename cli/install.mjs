// `sizhi install` / `sizhi uninstall`: safe, explicit-scope registration of sizhi MCP server & SKILL.md.
// Programmatic installAgentIntegration/uninstallAgentIntegration run synchronously on explicit opts (tests use temp dirs).
// CLI runInstallCli enforces plan preview, interactive confirmation and non-interactive mandatory --yes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { REPO_ROOT } from './node-runtime.mjs';

const MCP_ENTRY_KEY = 'sizhi';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);
const SKILL_DIR_NAME = 'legal-verifier';
const EXAMPLE_NAMES = [
  'selfcheck.example.json',
  'selfcheck.reject.example.json',
  'selfcheck.elimination.example.json',
];

export const AGENT_PRESETS = {
  'claude-code': { label: 'Claude Code', configKey: 'mcpServers', projectConfigRel: ['.mcp.json'], skillRel: ['.claude', 'skills'] },
  cursor: { label: 'Cursor', configKey: 'mcpServers', projectConfigRel: ['.cursor', 'mcp.json'], skillRel: ['.cursor', 'skills'] },
  'claude-desktop': { label: 'Claude Desktop', configKey: 'mcpServers', projectConfigRel: null, skillRel: ['.claude', 'skills'] },
  vscode: { label: 'VS Code (MCP)', configKey: 'servers', projectConfigRel: ['.vscode', 'mcp.json'], skillRel: ['.vscode', 'skills'] },
};

function classedError(code, message, exitCode, extra) {
  const e = new Error(message);
  e.code = code;
  e.exitCode = exitCode;
  if (extra) Object.assign(e, extra);
  return e;
}

function usageError(message) {
  return classedError('SIZHI_USAGE', message, 2);
}

function conflictError(message) {
  return classedError('SIZHI_CONFLICT', message, 1);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function fileSha256(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}

function timestampStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function writeBackupFileUnique(filePath, rawContent) {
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

function formatJsonLike(rawOriginal, nextObj) {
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

function userConfigPathFor(agentKey, homeDir, platform, procEnv) {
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

function buildPresetTarget(agentKey, scope, opts) {
  const preset = AGENT_PRESETS[agentKey];
  if (!preset) throw usageError(`未知 --agent：${agentKey}（支持 ${Object.keys(AGENT_PRESETS).join('/')}）`);
  const homeDir = path.resolve(opts.homeDir || process.env.SIZHI_INSTALL_HOME || os.homedir());
  const projectDir = path.resolve(opts.projectDir || process.cwd());
  if (scope === 'project' && !preset.projectConfigRel) {
    throw usageError(`${preset.label} 不支持项目级 MCP 配置（不支持 --scope project）。请改用 --scope user（全局用户级）或 --config 指定配置文件路径。`);
  }
  const configPath = scope === 'user'
    ? userConfigPathFor(agentKey, homeDir, opts.platform || process.platform, opts.processEnv || process.env)
    : path.join(projectDir, ...preset.projectConfigRel);
  const skillRootBase = scope === 'user' ? homeDir : projectDir;
  const skillBase = opts.skillDir ? path.resolve(opts.skillDir) : path.join(skillRootBase, ...preset.skillRel);
  return {
    configPath,
    skillBase,
    presetKey: opts.configKey || preset.configKey,
    scope,
    scopeLabel: scope === 'user' ? '全局用户级 (user)' : `项目级 (project，目录 ${projectDir})`,
    agentKey,
    agentLabel: preset.label,
  };
}

function validateAgentOpt(agent) {
  if (!agent || agent === 'auto') return;
  if (!AGENT_PRESETS[agent]) {
    throw usageError(`未知 --agent：${agent}（支持 ${Object.keys(AGENT_PRESETS).join('/')} 或 auto）`);
  }
}

function resolveSingleTarget(opts, action) {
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
  if (agent !== 'auto') {
    return buildPresetTarget(agent, opts.scope, opts);
  }

  const candidates = Object.keys(AGENT_PRESETS)
    .filter((k) => !(opts.scope === 'project' && k === 'claude-desktop'))
    .map((k) => buildPresetTarget(k, opts.scope, opts));
  const existing = candidates.filter((t) => fs.existsSync(t.configPath));
  if (existing.length === 1) {
    return { ...existing[0], autoPicked: true };
  }
  if (existing.length > 1) {
    const lines = existing.map((t, i) => `  ${i + 1}) ${t.agentLabel} -> ${t.configPath}`).join('\n');
    throw classedError(
      'SIZHI_AMBIGUOUS_AGENT',
      `--agent auto 检测到多个已存在的 ${opts.scope === 'user' ? '全局' : '项目级'}配置文件，拒绝擅自多选/批量写入：\n${lines}\n请用 --agent <${Object.keys(AGENT_PRESETS).join('|')}> 明确指定其中一个`,
      1,
      { candidates: existing.map((t) => ({ agentKey: t.agentKey, agentLabel: t.agentLabel, configPath: t.configPath })) },
    );
  }
  throw classedError(
    'SIZHI_NO_AGENT_FOUND',
    `在当前 ${opts.scope === 'user' ? '全局用户级' : '项目级'}范围内没有找到已存在的 Agent 配置文件（auto 模式不擅自新建任何配置）。请显式传 --agent <claude-code|cursor|claude-desktop|vscode> 指定目标，或传 --config 指定配置文件路径`,
    1,
  );
}

function readConfigFileSafe(configPath) {
  if (!fs.existsSync(configPath)) return { existed: false, raw: '', obj: {} };
  const raw = fs.readFileSync(configPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) return { existed: true, raw, obj: {} };
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw classedError('SIZHI_CONFIG_INVALID', `目标 MCP 配置为非法 JSON，已拒绝改动（未做任何写入）：${configPath} — ${e.message}`, 2);
  }
  if (!isPlainObject(obj)) {
    throw classedError('SIZHI_CONFIG_INVALID', `目标 MCP 配置顶层必须是 JSON 对象，已拒绝改动：${configPath}`, 2);
  }
  return { existed: true, raw, obj };
}

function resolveConfigKey(opts, target, existing, prevReceipt) {
  if (opts.configKey) return opts.configKey;
  if (prevReceipt && prevReceipt.configKey) return prevReceipt.configKey;
  if (target.presetKey) return target.presetKey;
  if (isPlainObject(existing.servers) && !isPlainObject(existing.mcpServers)) return 'servers';
  return 'mcpServers';
}

function resolveDefaultExecutable(opts) {
  const raw = opts.executablePath || process.env.SIZHI_EXECUTABLE || (IS_BUNDLED ? process.execPath : '');
  if (!raw) {
    throw usageError('开发模式下运行 install 请显式传入 --executable <可执行文件路径>（正式打包二进制会自动使用自身路径）');
  }
  const abs = path.resolve(raw);
  if (!path.isAbsolute(abs)) throw usageError(`executable 必须为绝对路径：${raw}`);
  return abs;
}

function resolveSkillText(opts) {
  if (typeof opts.skillContent === 'string') return opts.skillContent;
  if (typeof globalThis.__SIZHI_EMBEDDED_SKILL_MD__ === 'string' && globalThis.__SIZHI_EMBEDDED_SKILL_MD__.length > 0) {
    return globalThis.__SIZHI_EMBEDDED_SKILL_MD__;
  }
  const p = path.join(opts.root || REPO_ROOT, 'skills', SKILL_DIR_NAME, 'SKILL.md');
  if (!fs.existsSync(p)) throw conflictError(`找不到内置 Skill 文件：${p}`);
  return fs.readFileSync(p, 'utf8');
}

function resolveSkillExampleBuffers(opts) {
  const out = {};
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

function receiptPathFor(configPath) {
  return `${configPath}.sizhi-install.json`;
}

function readReceipt(configPath) {
  const p = receiptPathFor(configPath);
  if (!fs.existsSync(p)) return { receipt: null, warning: null };
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!isPlainObject(j) || j.version !== 1) {
      return { receipt: null, warning: `安装记录文件版本或格式无法识别，已按无安装记录处理：${p}` };
    }
    return { receipt: j, warning: null };
  } catch (e) {
    return { receipt: null, warning: `安装记录文件不是合法 JSON，已按无安装记录处理：${p}（${e.message}）` };
  }
}

export function planInstall(opts = {}) {
  const target = resolveSingleTarget(opts, 'install');
  const executable = resolveDefaultExecutable(opts);
  const args = Array.isArray(opts.args) ? opts.args.slice() : ['mcp'];
  const skipSkill = Boolean(opts.skipSkill);
  const serverEntry = opts.env ? { command: executable, args, env: opts.env } : { command: executable, args };
  const serverEntrySha256 = sha256Hex(canonical(serverEntry));

  const { existed, raw, obj } = readConfigFileSafe(target.configPath);
  const { receipt, warning: receiptWarning } = readReceipt(target.configPath);

  const configKey = resolveConfigKey(opts, target, obj, receipt);
  const curGroup = isPlainObject(obj[configKey]) ? obj[configKey] : {};
  const existingEntry = curGroup[MCP_ENTRY_KEY];

  let entryAction = 'add';
  let entryConflictReason = '';
  if (existingEntry !== undefined) {
    if (canonical(existingEntry) === canonical(serverEntry)) {
      entryAction = 'unchanged';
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
  const configChanged = !existed || nextRaw !== raw;

  const skillDir = path.join(target.skillBase, SKILL_DIR_NAME);
  const skillItems = [];
  if (!skipSkill) {
    const filesToWrite = [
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

  const createdConfigFile = receipt ? Boolean(receipt.createdConfigFile) : !existed;
  return {
    ok: true,
    action: 'install',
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
    receiptPath: receiptPathFor(target.configPath),
    receiptFound: Boolean(receipt),
    receiptWarning,
    hasExistingConfig: existed,
    createdConfigFile,
    configChanged,
    rawBefore: existed ? raw : null,
    nextRaw,
    existingEntry,
    entryAction,
    entryConflictReason,
    skillItems,
    skipSkill,
    conflicts,
    hasConflicts: conflicts.length > 0,
  };
}

export function installAgentIntegration(opts = {}) {
  const p = planInstall(opts);
  const allowOverwrite = Boolean(opts.force || opts.overwriteApproved);
  if (p.hasConflicts && !allowOverwrite) {
    throw conflictError(`安装被安全保护拒绝（未做任何写入）：\n${p.conflicts.map((c) => `  - ${c}`).join('\n')}\n如确认覆盖，请先备份或在交互提示中确认，非交互环境显式加 --force`);
  }

  const backups = [];
  if (p.hasExistingConfig && p.configChanged && p.rawBefore !== null) {
    backups.push(writeBackupFileUnique(p.configPath, p.rawBefore));
  }

  const installedSkillHashes = {};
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

  const receipt = {
    version: 1,
    tool: 'sizhi',
    configPath: p.configPath,
    configKey: p.configKey,
    serverEntry: p.serverEntry,
    serverEntrySha256: p.serverEntrySha256,
    skillDir: p.skillDir,
    skillFiles: p.skipSkill ? {} : installedSkillHashes,
    createdConfigFile: p.createdConfigFile,
    installedAt: new Date().toISOString(),
  };
  writeFileAtomic(p.receiptPath, JSON.stringify(receipt, null, 2) + '\n');

  const notes = [];
  if (p.receiptWarning) notes.push(p.receiptWarning);
  if (p.entryAction === 'update-owned') notes.push(`已更新已有安装记录对应的 sizhi 条目（command 由 ${JSON.stringify(p.existingEntry?.command)} 更新为 ${JSON.stringify(p.command)}）`);
  if (allowOverwrite && p.hasConflicts) notes.push('已按 --force/用户确认覆盖原有冲突项（被覆盖文件已做时间戳备份）');

  const item = {
    ok: true,
    action: 'install',
    configPath: p.configPath,
    configKey: p.configKey,
    command: p.command,
    args: p.args,
    scopeLabel: p.scopeLabel,
    agentLabel: p.agentLabel,
    skillDir: p.skillDir,
    skillFiles: p.skipSkill ? [] : Object.keys(installedSkillHashes).map((rel) => path.join(p.skillDir, ...rel.split('/'))),
    backupPaths: backups,
    backups,
    receiptPath: p.receiptPath,
    configChanged: p.configChanged,
    changed: p.configChanged || p.skillItems.some((s) => s.action !== 'unchanged'),
    notes,
  };
  return { ok: true, action: 'install', ...item, results: [item] };
}

export function planUninstall(opts = {}) {
  const target = resolveSingleTarget(opts, 'uninstall');
  const { existed, raw, obj } = readConfigFileSafe(target.configPath);
  const { receipt, warning: receiptWarning } = readReceipt(target.configPath);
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

  const skillDir = (!opts.skillDir && receipt && typeof receipt.skillDir === 'string' && receipt.skillDir)
    ? path.resolve(receipt.skillDir)
    : path.join(target.skillBase, SKILL_DIR_NAME);
  const skillRelCandidates = ['SKILL.md', ...EXAMPLE_NAMES.map((n) => `examples/${n}`)];
  const skillFilesPlan = [];
  if (!opts.skipSkill) {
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
    action: 'uninstall',
    plan: true,
    target: {
      configPath: target.configPath,
      skillDir: opts.skipSkill ? null : skillDir,
      skillBase: target.skillBase,
      configKey,
      scopeLabel: target.scopeLabel,
      agentLabel: target.agentLabel,
    },
    scopeLabel: target.scopeLabel,
    agentLabel: target.agentLabel,
    configPath: target.configPath,
    skillDir: opts.skipSkill ? null : skillDir,
    configKey,
    configExisted: existed,
    rawBefore: existed ? raw : null,
    objBefore: obj,
    entryPresent: currentEntry !== undefined,
    entryState,
    skillFilesPlan,
    hasReceipt: Boolean(receipt),
    receiptPath: receiptPathFor(target.configPath),
    receiptWarning,
    receiptCreatedConfigFile: receipt ? Boolean(receipt.createdConfigFile) : null,
    receipt,
    modifiedCandidates,
  };
}

export function uninstallAgentIntegration(opts = {}) {
  const p = planUninstall(opts);
  const clearModified = Boolean(opts.force || opts.removeModified);

  const removedFiles = [];
  const keptItems = [];
  const clearedItems = [];

  const next = { ...p.objBefore };
  let entryRemoved = false;
  if (p.entryPresent) {
    if (p.entryState === 'unmodified-owned' || clearModified) {
      const group = { ...next[p.configKey] };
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

  if (!opts.skipSkill) {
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
    const remainingSkillFiles = {};
    if (p.receipt.skillFiles && typeof p.receipt.skillFiles === 'object') {
      for (const [rel, h] of Object.entries(p.receipt.skillFiles)) {
        const absP = path.join(p.skillDir || path.join(p.target.skillBase, SKILL_DIR_NAME), ...rel.split('/'));
        if (fs.existsSync(absP)) remainingSkillFiles[rel] = h;
      }
    }
    if (!entryRemoved || Object.keys(remainingSkillFiles).length > 0) {
      const updatedReceipt = {
        ...p.receipt,
        serverEntry: entryRemoved ? null : p.receipt.serverEntry,
        serverEntrySha256: entryRemoved ? '' : p.receipt.serverEntrySha256,
        skillFiles: remainingSkillFiles,
      };
      writeFileAtomic(p.receiptPath, JSON.stringify(updatedReceipt, null, 2) + '\n');
    } else if (fs.existsSync(p.receiptPath)) {
      fs.rmSync(p.receiptPath, { force: true });
    }
  }

  const notes = [];
  if (p.receiptWarning) notes.push(p.receiptWarning);
  if (!p.hasReceipt) {
    notes.push('未找到新版安装记录文件：无记录匹配的现有 sizhi 项按「对不上」处理，默认保留，确认要清除可加 --force 重跑（非交互需同时加 --yes）');
  }
  if (keptItems.length > 0) {
    notes.push(`有 ${keptItems.length} 项按「保留」档未删除（见 keptItems）；如需连它们一起清除，请备份后重跑并加 --force（非交互同时加 --yes）`);
  }

  const item = {
    ok: true,
    action: 'uninstall',
    configPath: p.configPath,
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
    notes,
  };
  return { ok: true, action: 'uninstall', ...item, results: [item] };
}

function formatPlanText(p, clearModifiedPreview = false) {
  const lines = [];
  lines.push(`[操作计划] ${p.action === 'install' ? '安装' : '卸载'} — ${p.agentLabel} · ${p.scopeLabel}`);
  lines.push(`  配置文件：${p.configPath}`);
  lines.push(`  配置分组键：${p.configKey}`);
  if (p.action === 'install') {
    lines.push(`  注册程序：${p.command} ${p.args.join(' ')}`);
    lines.push(`  Skill 目录：${p.skillDir || '（--no-skill 跳过）'}`);
    lines.push(`  配置动作：${p.entryAction}${p.configChanged ? '' : '（无内容变化，不重写）'}`);
    if (p.entryAction === 'update-owned') {
      lines.push(`    旧 command：${p.existingEntry?.command} -> 新 command：${p.command}`);
    }
    for (const s of p.skillItems || []) {
      if (s.action !== 'unchanged') lines.push(`  Skill 文件：${s.rel} -> ${s.action}`);
    }
  } else {
    lines.push(`  将删除 sizhi 配置条目：${p.entryState === 'unmodified-owned' || (clearModifiedPreview && p.entryState === 'modified-or-untracked') ? '是' : (p.entryPresent ? '否（保留）' : '配置中无此条目')}`);
    for (const s of p.skillFilesPlan || []) {
      if (!s.onDisk) continue;
      const del = s.state === 'unmodified-owned' || clearModifiedPreview;
      lines.push(`  Skill 文件 ${s.rel}：${del ? '删除' : '保留（改动项默认保留）'}`);
    }
    if (p.modifiedCandidates.length > 0) {
      lines.push(`  检测到 ${p.modifiedCandidates.length} 项被改动或无记录项：${clearModifiedPreview ? '按「清除」处理' : '按「保留」处理'}`);
      for (const m of p.modifiedCandidates) lines.push(`    - ${m.label}（${m.detail}）`);
    }
    lines.push('  提示：备份文件不会被删除；卸载后请重启 Agent 生效');
  }
  if (p.receiptPath) lines.push(`  安装记录文件：${p.receiptPath}`);
  lines.push('  注意：操作完成后需重启对应 Agent（或重开会话）使 MCP 配置生效');
  return lines.join('\n');
}

function formatResultText(r) {
  const lines = [];
  if (r.action === 'install') {
    lines.push(`[安装完成] ${r.agentLabel} · ${r.scopeLabel}`);
    lines.push(`  配置文件：${r.configPath}（${r.configChanged ? '已写入' : '无变化'}，键 ${r.configKey}.sizhi）`);
    lines.push(`  程序路径：${r.command} ${r.args.join(' ')}`);
    if (r.skillDir) lines.push(`  Skill 已安装到：${r.skillDir}（SKILL.md 与 3 个示例文件）`);
    for (const b of r.backupPaths || []) lines.push(`  已创建备份：${b}`);
    lines.push(`  安装记录：${r.receiptPath}`);
  } else {
    lines.push(`[卸载完成] ${r.agentLabel} · ${r.scopeLabel}`);
    lines.push(`  配置文件：${r.configPath}${r.deletedConfigFile ? '（本次安装新建的空文件已移除）' : ''}`);
    lines.push(`  sizhi 配置条目：${r.removedEntry ? '已移除' : '未移除/保留'}`);
    lines.push(`  已删除 Skill 文件数：${r.removedFiles.length}${r.clearedItems.length ? `（其中含按「清除」处理的改动项 ${r.clearedItems.length} 项）` : ''}`);
    if (r.keptItems.length > 0) {
      lines.push(`  [保留项] 以下 ${r.keptItems.length} 项被改动或无记录，已按默认「保留」档留在原地：`);
      for (const k of r.keptItems) lines.push(`    - ${k.label}：${k.path}（${k.reason}）`);
      lines.push('  如需连这些保留项一起清除，请重跑并加 --force（非交互环境还需同时加 --yes）');
    }
    if (r.deletedConfigFile === false && r.configChanged) lines.push('  原配置文件已保留（仅移除未改动的 sizhi 键，未删除整个原有文件）');
  }
  for (const n of r.notes || []) lines.push(`  说明：${n}`);
  lines.push('  提醒：请重启对应 Agent（或重开会话）使 MCP 配置变更生效');
  return lines.join('\n');
}

function isYesAnswer(s) {
  return /^(y|yes)$/i.test(String(s || '').trim());
}

const CLI_USAGE_TEXT = '用法：sizhi install|uninstall [--scope user|project [--project-dir <目录>]] [--agent claude-code|cursor|claude-desktop|vscode|auto] [--config <文件> [--skill-dir <目录>]] [--config-key <键>] [--executable <路径>] [--no-skill] [--dry-run] [-y|--yes] [--force] [--json]';

function parseCliArgs(argv) {
  const opts = { agent: 'auto', args: ['mcp'] };
  const valueFlags = {
    '--config': 'configPath',
    '--config-key': 'configKey',
    '--agent': 'agent',
    '--skill-dir': 'skillDir',
    '--executable': 'executablePath',
    '--scope': 'scope',
    '--project-dir': 'projectDir',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (valueFlags[a]) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw usageError(`参数 ${a} 缺少值\n${CLI_USAGE_TEXT}`);
      opts[valueFlags[a]] = argv[++i];
    } else if (a === '--no-skill') opts.skipSkill = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--json') opts.json = true;
    else throw usageError(`未知参数：${a}\n${CLI_USAGE_TEXT}`);
  }
  return opts;
}

export async function runInstallCli(argv, action = 'install', io = {}) {
  const outStream = io.stdout || process.stdout;
  const errStream = io.stderr || process.stderr;
  const inStream = io.stdin || process.stdin;
  const isTTY = io.isTTY !== undefined ? Boolean(io.isTTY) : Boolean(inStream.isTTY && outStream.isTTY);
  const writeOut = (s) => outStream.write(`${s}\n`);
  const writeErr = (s) => errStream.write(`${s}\n`);

  let askFn = io.ask;
  let rl = null;
  if (!askFn && isTTY) {
    rl = readline.createInterface({ input: inStream, output: outStream });
    askFn = (q) => rl.question(q);
  }

  try {
    let opts;
    try {
      opts = parseCliArgs(argv);
    } catch (e) {
      const msg = e.message || String(e);
      if (optsWantsJson(argv)) writeOut(JSON.stringify({ ok: false, error: msg }));
      else writeErr(`参数错误：${msg}`);
      return 2;
    }

    const fail = (code, msg, payload) => {
      if (opts.json) writeOut(JSON.stringify(payload || { ok: false, action, error: msg, exitCode: code }, null, 2));
      else writeErr(msg);
      return code;
    };

    if (!opts.configPath && !opts.scope) {
      if (isTTY && typeof askFn === 'function') {
        writeOut('未指定安装/卸载范围，请选择（避免误写全局）：');
        writeOut('  1) 全局用户级 (user)');
        writeOut('  2) 项目级 (project，默认当前目录，可另传 --project-dir)');
        const ans = String(await askFn('请输入 1 或 2（直接回车或其他输入取消）：')).trim();
        if (ans === '1' || ans === 'user') opts.scope = 'user';
        else if (ans === '2' || ans === 'project') opts.scope = 'project';
        else return fail(1, '已取消，未做任何改动。');
      } else {
        return fail(2, `未指定目标范围（不会默认操作全局配置）。请传 --scope user 或 --scope project，或传 --config <配置文件路径>\n${CLI_USAGE_TEXT}`);
      }
    }

    const resolveTargetInteractive = async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          resolveSingleTarget(opts, action);
          return { ok: true };
        } catch (e) {
          if (e && e.code === 'SIZHI_AMBIGUOUS_AGENT') {
            if (isTTY && typeof askFn === 'function') {
              writeErr(e.message);
              writeOut('请选择其中一个目标（不会同时写入多个）：');
              e.candidates.forEach((c, idx) => writeOut(`  ${idx + 1}) ${c.agentLabel} -> ${c.configPath}`));
              const ans = String(await askFn('请输入序号（直接回车或其他输入取消）：')).trim();
              const idx = Number(ans);
              if (Number.isInteger(idx) && idx >= 1 && idx <= e.candidates.length) {
                opts.agent = e.candidates[idx - 1].agentKey;
                continue;
              }
              return { ok: false, code: 1, msg: '已取消，未做任何改动。' };
            }
            return { ok: false, code: e.exitCode || 1, msg: e.message };
          }
          return { ok: false, code: e.exitCode || 1, msg: e.message || String(e) };
        }
      }
      return { ok: false, code: 1, msg: '目标选择未确定，已取消。' };
    };

    const targetCheck = await resolveTargetInteractive();
    if (!targetCheck.ok) return fail(targetCheck.code, targetCheck.msg);

    if (opts.dryRun) {
      if (action === 'uninstall') {
        const p = planUninstall(opts);
        if (opts.json) writeOut(JSON.stringify(uSummary(p, Boolean(opts.force)), null, 2));
        else writeOut(formatPlanText(p, Boolean(opts.force)));
      } else {
        const p = planInstall(opts);
        if (opts.json) writeOut(JSON.stringify({ ...pSummary(p), skillItems: p.skillItems.map((s) => ({ rel: s.rel, path: s.path, action: s.action, existsOnDisk: s.existsOnDisk })) }, null, 2));
        else writeOut(formatPlanText(p));
      }
      return 0;
    }

    if (action === 'install') {
      const initialPlan = planInstall(opts);
      let allowOverwrite = Boolean(opts.force);
      if (initialPlan.hasConflicts && !allowOverwrite) {
        if (isTTY && typeof askFn === 'function') {
          writeOut('检测到以下同名/已修改冲突项：');
          for (const c of initialPlan.conflicts) writeOut(`  - ${c}`);
          const ans = String(await askFn('是否允许覆盖这些冲突项（覆盖前会自动备份原文件）？输入 y 允许，其他输入取消：')).trim();
          if (isYesAnswer(ans)) allowOverwrite = true;
          else return fail(1, '已取消安装，未做任何改动。');
        } else {
          const preview = formatPlanText(initialPlan);
          if (opts.json) writeOut(JSON.stringify({ ok: false, action, dryRunPreview: pSummary(initialPlan), error: '非交互环境存在同名/已修改冲突，默认拒绝覆盖；请确认后用 --force 覆盖', conflicts: initialPlan.conflicts }, null, 2));
          else writeErr(`${preview}\n安装被安全保护拒绝（未做任何写入）：\n${initialPlan.conflicts.map((c) => `  - ${c}`).join('\n')}\n非交互环境确认覆盖请显式加 --force 和 --yes，或先加 --dry-run 查看计划。`);
          return 1;
        }
      }
      if (!isTTY && !opts.yes) {
        const p = planInstall(opts);
        if (opts.json) writeOut(JSON.stringify({ ok: false, action, requiresYes: true, plan: pSummary(p), error: '非交互环境执行必须显式传 --yes' }, null, 2));
        else writeOut(`${formatPlanText(p)}\n非交互环境执行安装必须显式加 --yes 确认（可先加 --dry-run 预览）。本次未做任何写入。`);
        return 1;
      }
      if (isTTY && !opts.yes && typeof askFn === 'function') {
        writeOut(formatPlanText(planInstall({ ...opts })));
        const ans = String(await askFn('确认执行上述安装？输入 y 确认（默认取消）：')).trim();
        if (!isYesAnswer(ans)) return fail(1, '已取消安装，未做任何改动。');
      }
      const res = installAgentIntegration({ ...opts, overwriteApproved: allowOverwrite });
      writeOut(opts.json ? JSON.stringify(res, null, 2) : formatResultText(res));
      return 0;
    }

    let removeModifiedChoice = Boolean(opts.force);
    if (isTTY && !opts.yes && typeof askFn === 'function') {
      const pre = planUninstall(opts);
      if (pre.modifiedCandidates.length > 0 && !opts.force) {
        writeOut(`检测到 ${pre.modifiedCandidates.length} 项安装后被修改或无安装记录的内容：`);
        for (const m of pre.modifiedCandidates) writeOut(`  - ${m.label}（${m.detail}）`);
        const ans = String(await askFn('请选择处理方式：输入 r 保留（默认） / 输入 d 清除：')).trim();
        removeModifiedChoice = /^(d|del|delete|clear)$/i.test(ans);
      }
      writeOut(formatPlanText(planUninstall({ ...opts }), removeModifiedChoice));
      const ans = String(await askFn('确认执行上述卸载？输入 y 确认（默认取消）：')).trim();
      if (!isYesAnswer(ans)) return fail(1, '已取消卸载，未做任何改动。');
    } else if (!isTTY && !opts.yes) {
      const p = planUninstall(opts);
      if (opts.json) writeOut(JSON.stringify({ ok: false, action, requiresYes: true, plan: uSummary(p, opts.force), error: '非交互环境执行必须显式传 --yes' }, null, 2));
      else writeOut(`${formatPlanText(p, Boolean(opts.force))}\n非交互环境执行卸载必须显式加 --yes 确认（可先加 --dry-run 预览）。本次未做任何改动。`);
      return 1;
    }

    const res = uninstallAgentIntegration({ ...opts, removeModified: removeModifiedChoice });
    writeOut(opts.json ? JSON.stringify(res, null, 2) : formatResultText(res));
    return 0;
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    const code = e && Number.isInteger(e.exitCode) ? e.exitCode : 1;
    const optsJson = argv.includes('--json');
    if (optsJson) writeOut(JSON.stringify({ ok: false, action, error: msg, code: e && e.code ? e.code : 'ERROR' }, null, 2));
    else writeErr(`执行失败：${msg}`);
    return code;
  } finally {
    if (rl) rl.close();
  }
}

function optsWantsJson(argv) {
  return Array.isArray(argv) && argv.includes('--json');
}

function pSummary(p) {
  return {
    plan: true, action: p.action, scopeLabel: p.scopeLabel, agentLabel: p.agentLabel, configPath: p.configPath, skillDir: p.skillDir,
    configKey: p.configKey, command: p.command, args: p.args, entryAction: p.entryAction, conflicts: p.conflicts,
  };
}

function uSummary(p, clearModified) {
  return {
    plan: true, action: p.action, scopeLabel: p.scopeLabel, agentLabel: p.agentLabel, configPath: p.configPath, configKey: p.configKey,
    entryPresent: p.entryPresent, entryState: p.entryState, modifiedCandidates: p.modifiedCandidates,
    modifiedPolicy: clearModified ? 'clear' : 'keep',
  };
}
