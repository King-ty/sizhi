// `sizhi install` / `sizhi uninstall`: register sizhi MCP server & SKILL.md into a local Agent's config.
// Never touches real user home configs during tests: tests pass explicit configPath/skillDir/homeDir.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './node-runtime.mjs';

const MCP_ENTRY_KEY = 'sizhi';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);


export const AGENT_PRESETS = {
  'claude-code': {
    label: 'Claude Code',
    configRel: '.claude.json',
    configKey: 'mcpServers',
    skillRel: '.claude/skills',
  },
  cursor: {
    label: 'Cursor',
    configRel: '.cursor/mcp.json',
    configKey: 'mcpServers',
    skillRel: '.cursor/skills',
  },
  'claude-desktop': {
    label: 'Claude Desktop',
    configRel: 'Library/Application Support/Claude/claude_desktop_config.json',
    configKey: 'mcpServers',
    skillRel: '.claude/skills',
  },
  vscode: {
    label: 'VS Code (MCP)',
    configRel: 'Library/Application Support/Code/User/mcp.json',
    configKey: 'servers',
    skillRel: '.vscode/skills',
  },
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

function resolveSkillText(opts) {
  if (typeof opts.skillContent === 'string') return opts.skillContent;
  if (typeof globalThis.__SIZHI_EMBEDDED_SKILL_MD__ === 'string' && globalThis.__SIZHI_EMBEDDED_SKILL_MD__.length > 0) {
    return globalThis.__SIZHI_EMBEDDED_SKILL_MD__;
  }
  return fs.readFileSync(path.join(opts.root || REPO_ROOT, 'skills/legal-verifier/SKILL.md'), 'utf8');
}

function resolveDefaultExecutable(opts) {
  const raw = opts.executablePath || process.env.SIZHI_EXECUTABLE || (IS_BUNDLED ? process.execPath : '');
  if (!raw) {
    throw new Error('开发模式下运行 install 请显式传入 --executable <可执行绝对路径>（正式打包二进制会自动使用自身绝对路径）');
  }
  const abs = path.resolve(raw);
  if (!path.isAbsolute(abs)) throw new Error(`command 必须为绝对路径：${raw}`);
  return abs;
}

function resolveTargets(opts) {
  const homeDir = path.resolve(opts.homeDir || process.env.SIZHI_INSTALL_HOME || os.homedir());
  if (opts.configPath) {
    const configPath = path.resolve(opts.configPath);
    const skillBase = opts.skillDir ? path.resolve(opts.skillDir) : path.join(path.dirname(configPath), 'sizhi-skills');
    return [{ configPath, skillBase, presetKey: opts.configKey || (opts.agent && AGENT_PRESETS[opts.agent]?.configKey) || '' }];
  }
  const agent = opts.agent || 'auto';
  const home = homeDir;
  if (agent !== 'auto') {
    const p = AGENT_PRESETS[agent];
    if (!p) throw new Error(`未知 --agent：${agent}（支持 ${Object.keys(AGENT_PRESETS).join('/')} 或 auto）`);
    return [{
      configPath: path.join(home, p.configRel),
      skillBase: opts.skillDir ? path.resolve(opts.skillDir) : path.join(home, p.skillRel),
      presetKey: opts.configKey || p.configKey,
    }];
  }

  const existing = Object.entries(AGENT_PRESETS)
    .map(([k, p]) => ({ k, p }))
    .filter(({ p }) => fs.existsSync(path.join(home, p.configRel)))
    .map(({ p }) => ({
      configPath: path.join(home, p.configRel),
      skillBase: opts.skillDir ? path.resolve(opts.skillDir) : path.join(home, p.skillRel),
      presetKey: opts.configKey || p.configKey,
    }));
  if (existing.length > 0) return existing;
  const def = AGENT_PRESETS['claude-code'];
  return [{
    configPath: path.join(home, def.configRel),
    skillBase: opts.skillDir ? path.resolve(opts.skillDir) : path.join(home, def.skillRel),
    presetKey: opts.configKey || def.configKey,
  }];
}

function writeJsonAtomic(filePath, rawText) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, rawText, 'utf8');
  fs.renameSync(tmp, filePath);
}

export function installAgentIntegration(opts = {}) {
  const executable = resolveDefaultExecutable(opts);
  const args = Array.isArray(opts.args) ? opts.args.slice() : ['mcp'];
  const skipSkill = Boolean(opts.skipSkill);
  const skillText = skipSkill ? '' : resolveSkillText(opts);
  const targets = resolveTargets(opts);
  const results = [];

  for (const t of targets) {
    let existing = {};
    let existed = false;
    let rawBefore = '';
    if (fs.existsSync(t.configPath)) {
      existed = true;
      rawBefore = fs.readFileSync(t.configPath, 'utf8');
      if (rawBefore.trim() !== '') {
        try {
          existing = JSON.parse(rawBefore);
        } catch (e) {
          throw new Error(`目标 MCP 配置为非法 JSON（无法解析），已拒绝写入（未做任何改动）：${t.configPath} — ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (!isPlainObject(existing)) {
        throw new Error(`目标 MCP 配置顶层必须是 JSON 对象，已拒绝写入：${t.configPath}`);
      }
    }

    const configKey = t.presetKey || (isPlainObject(existing.servers) && !isPlainObject(existing.mcpServers) ? 'servers' : 'mcpServers');
    const curGroup = isPlainObject(existing[configKey]) ? existing[configKey] : {};
    const serverEntry = opts.env ? { command: executable, args, env: opts.env } : { command: executable, args };
    const next = {
      ...existing,
      [configKey]: { ...curGroup, [MCP_ENTRY_KEY]: serverEntry },
    };
    const rawAfter = JSON.stringify(next, null, 2) + '\n';

    const bakPath = `${t.configPath}.sizhi-bak`;
    if (existed && !fs.existsSync(bakPath)) {
      writeJsonAtomic(bakPath, rawBefore);
    }
    if (rawAfter !== rawBefore) {
      writeJsonAtomic(t.configPath, rawAfter);
    }

    let skillDir = '';
    if (!skipSkill) {
      skillDir = path.join(t.skillBase, 'legal-verifier');
      fs.mkdirSync(path.join(skillDir, 'examples'), { recursive: true });
      writeJsonAtomic(path.join(skillDir, 'SKILL.md'), skillText);
      for (const ex of ['selfcheck.example.json', 'selfcheck.reject.example.json']) {
        const src = path.join(opts.root || REPO_ROOT, 'skills/legal-verifier/examples', ex);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(skillDir, 'examples', ex));
      }
    }

    results.push({
      ok: true,
      action: 'install',
      configPath: t.configPath,
      configKey,
      command: executable,
      args,
      backupPath: existed ? bakPath : null,
      skillDir: skipSkill ? null : skillDir,
      changed: rawAfter !== rawBefore,
    });
  }
  return { ok: true, results };
}

export function uninstallAgentIntegration(opts = {}) {
  const targets = resolveTargets(opts);
  const results = [];

  for (const t of targets) {
    const bakPath = `${t.configPath}.sizhi-bak`;
    let removedAny = false;
    if (fs.existsSync(t.configPath)) {
      const raw = fs.readFileSync(t.configPath, 'utf8');
      const current = raw.trim() ? JSON.parse(raw) : {};
      if (!isPlainObject(current)) throw new Error(`目标配置顶层不是 JSON 对象，拒绝改动：${t.configPath}`);

      const next = { ...current };
      for (const key of ['mcpServers', 'servers']) {
        if (isPlainObject(next[key]) && MCP_ENTRY_KEY in next[key]) {
          removedAny = true;
          const group = { ...next[key] };
          delete group[MCP_ENTRY_KEY];
          if (Object.keys(group).length === 0) delete next[key];
          else next[key] = group;
        }
      }

      if (removedAny) {
        let restoredExactBackup = false;
        if (fs.existsSync(bakPath)) {
          try {
            const bakRaw = fs.readFileSync(bakPath, 'utf8');
            const bakObj = bakRaw.trim() ? JSON.parse(bakRaw) : {};
            if (canonical(bakObj) === canonical(next)) {
              writeJsonAtomic(t.configPath, bakRaw);
              restoredExactBackup = true;
            }
          } catch { /* fall through to write cleaned JSON */ }
          if (!restoredExactBackup) writeJsonAtomic(t.configPath, JSON.stringify(next, null, 2) + '\n');
        } else if (Object.keys(next).length === 0) {
          fs.rmSync(t.configPath, { force: true });
        } else {
          writeJsonAtomic(t.configPath, JSON.stringify(next, null, 2) + '\n');
        }
      }
      if (fs.existsSync(bakPath)) fs.rmSync(bakPath, { force: true });
    }

    // Clean up only sizhi-owned skill files; remove directory only when empty.
    if (t.skillBase) {
      const skillDir = path.join(t.skillBase, 'legal-verifier');
      for (const rel of ['SKILL.md', 'examples/selfcheck.example.json', 'examples/selfcheck.reject.example.json']) {
        fs.rmSync(path.join(skillDir, rel), { force: true });
      }
      for (const dir of [path.join(skillDir, 'examples'), skillDir]) {
        try { fs.rmdirSync(dir); } catch { /* non-empty dir left intact */ }
      }
    }

    results.push({ ok: true, action: 'uninstall', configPath: t.configPath, removed: removedAny });
  }
  return { ok: true, results };
}

export function runInstallCli(argv, action = 'install') {
  const opts = { agent: 'auto', args: ['mcp'] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--config') opts.configPath = argv[++i];
    else if (a === '--config-key') opts.configKey = argv[++i];
    else if (a === '--agent') opts.agent = argv[++i];
    else if (a === '--skill-dir') opts.skillDir = argv[++i];
    else if (a === '--executable') opts.executablePath = argv[++i];
    else if (a === '--no-skill') opts.skipSkill = true;
  }
  const res = action === 'uninstall' ? uninstallAgentIntegration(opts) : installAgentIntegration(opts);
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  return 0;
}
