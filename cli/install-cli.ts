import { readPreferences, setReportPolicy } from '../adapters/node-network.ts';
import readline from 'node:readline/promises';
import {
  type Action, type IntegrationOptions, IntegrationError, describeCandidate, isUniversalAlias, messageOf, usageError, resolveSingleTarget,
  installAgentIntegration, uninstallAgentIntegration, planInstall, planUninstall,
} from './install.ts';

interface IntegrationIO {
  stdout?: NodeJS.WritableStream & { isTTY?: boolean };
  stderr?: NodeJS.WritableStream;
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  isTTY?: boolean;
  ask?: (question: string) => string | Promise<string>;
}

function formatPlanText(p: ReturnType<typeof planInstall | typeof planUninstall>, clearModifiedPreview = false) {
  const lines = [];
  lines.push(`[操作计划] ${p.action === 'install' ? '安装' : '卸载'} — ${p.agentLabel} · ${p.scopeLabel}`);
  const mcp = p.action === 'install' ? !!p.command : p.entryPresent;
  if (mcp) {
    lines.push(`  配置文件：${p.configPath}`);
    lines.push(`  配置分组键：${p.configKey}`);
  }
  if (p.action === 'uninstall' && p.skillDir) lines.push('  Skill 目录：' + p.skillDir);
  if (p.records.skillPath && p.skillDir) lines.push('  此 Skill 由共用该目录的客户端共享，修改或移除会影响所有使用方。');
  if (p.action === 'uninstall' && !p.skillDir && p.records.skillPath) lines.push('  本次只处理指定客户端的 MCP，保留共享 Skill。');
  if (p.action === 'install') {
    if (!p.command) lines.push("  仅安装 Skill，使用本地 CLI。加装 MCP 可传 --with-mcp。");
    else lines.push(`  注册程序：${p.command} ${p.args.join(' ')}`);
    lines.push(`  Skill 目录：${p.skillDir || '（--no-skill 跳过）'}`);
    lines.push(`  配置动作：${p.entryAction}${p.configChanged ? '' : '（无内容变化，不重写）'}`);
    if (p.entryAction === 'keep-external') lines.push('  相同的 MCP 条目由用户管理，将保留原配置，不接管。');
    if (p.entryAction === 'adopt-existing') lines.push('  将接管已有 MCP 条目，允许后续升级和卸载。');
    if (p.entryAction === 'update-owned') {
      lines.push(`    旧 command：${p.existingCommand} -> 新 command：${p.command}`);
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
  if (mcp) lines.push('  注意：操作完成后需重启对应 Agent（或重开会话）使 MCP 配置生效');
  return lines.join('\n');
}

function formatResultText(r: ReturnType<typeof installAgentIntegration | typeof uninstallAgentIntegration>) {
  const lines = [];
  if (r.action === 'install') {
    lines.push(`[安装完成] ${r.agentLabel} · ${r.scopeLabel}`);
    if (r.command) lines.push(`  配置文件：${r.configPath}（${r.configChanged ? '已写入' : '无变化'}，键 ${r.configKey}.sizhi）`);
    if (!r.command) lines.push("  CLI + Skill 已就绪。未注册 MCP。");
    else lines.push(`  程序路径：${r.command} ${r.args.join(' ')}`);
    if (r.skillDir) lines.push(`  Skill 已安装到：${r.skillDir}（SKILL.md 与 3 个示例文件）`);
    for (const b of r.backupPaths || []) lines.push(`  已创建备份：${b}`);
    if (r.receiptPath) lines.push(`  安装记录：${r.receiptPath}`);
    if (r.skillDir && r.skillReceiptPath && r.skillReceiptPath !== r.receiptPath) {
      lines.push(`  Skill 安装记录：${r.skillReceiptPath}`);
    }
  } else {
    lines.push(`[卸载完成] ${r.agentLabel} · ${r.scopeLabel}`);
    if (r.configChanged) lines.push(`  配置文件：${r.configPath}${r.deletedConfigFile ? '（本次安装新建的空文件已移除）' : ''}`);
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
  if (r.configChanged) lines.push('  提醒：请重启对应 Agent（或重开会话）使 MCP 配置变更生效');
  return lines.join('\n');
}

function isYesAnswer(s: string) {
  return /^(y|yes)$/i.test(String(s || '').trim());
}

const CLI_USAGE_TEXT = '用法：sizhi install|uninstall [--scope user|project [--project-dir <目录>]] [--agent universal|codex|kimi|kimi-code|claude|claude-code|cursor|claude-desktop|vscode|auto] [--config <文件> [--skill-dir <目录>]] [--config-key <键>] [--executable <路径>] [--with-mcp | --no-skill] [--dry-run] [-y|--yes] [--force] [--json]';

function parseCliArgs(argv: string[]) {
  const opts: IntegrationOptions = { agent: 'auto', args: ['mcp'] };
  const valueFlags = {
    '--config': 'configPath',
    '--config-key': 'configKey',
    '--agent': 'agent',
    '--skill-dir': 'skillDir',
    '--executable': 'executablePath',
    '--scope': 'scope',
    '--project-dir': 'projectDir',
  } as const;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (Object.hasOwn(valueFlags, a)) {
      if (!argv[i + 1]?.trim() || argv[i + 1].startsWith('--')) throw usageError(`参数 ${a} 缺少值\n${CLI_USAGE_TEXT}`);
      opts[valueFlags[a as keyof typeof valueFlags]] = argv[++i];
    } else if (a === '--no-skill') opts.skipSkill = true;
    else if (a === '--with-mcp') opts.withMcp = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--json') opts.json = true;
    else throw usageError(`未知参数：${a}\n${CLI_USAGE_TEXT}`);
  }
  return opts;
}

export async function runInstallCli(argv: string[], action: Action = 'install', io: IntegrationIO = {}) {
  const outStream = io.stdout || process.stdout;
  const errStream = io.stderr || process.stderr;
  const inStream = io.stdin || process.stdin;
  const terminal = io.isTTY ?? Boolean(inStream.isTTY && outStream.isTTY);
  const interactive = terminal && !argv.some(a => ['--yes', '-y', '--dry-run', '--json'].includes(a));
  const writeOut = (s: string) => outStream.write(`${s}\n`);
  const writeErr = (s: string) => errStream.write(`${s}\n`);

  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    writeOut(CLI_USAGE_TEXT);
    writeOut('首次安装默认使用 .agents/skills/legal-verifier 通用 Skill（Codex、Kimi Code 等）。升级按原记录。');
    writeOut('指定 --agent 可选择专用目录。MCP 需指定具体客户端，--no-skill 只操作 MCP。');
    return 0;
  }

  let askFn = io.ask;
  let rl: readline.Interface | undefined;
  if (!askFn && interactive) {
    const prompt = readline.createInterface({ input: inStream, output: outStream });
    rl = prompt;
    askFn = (q) => prompt.question(q);
  }

  try {
    let opts: IntegrationOptions;
    try {
      opts = parseCliArgs(argv);
    } catch (e) {
      const msg = messageOf(e);
      if (optsWantsJson(argv)) writeOut(JSON.stringify({ ok: false, error: msg }));
      else writeErr(`参数错误：${msg}`);
      return 2;
    }

    const fail = (code: number, msg: string, payload?: object) => {
      if (opts.json) writeOut(JSON.stringify(payload || { ok: false, action, error: msg, exitCode: code }, null, 2));
      else writeErr(msg);
      return code;
    };

    if (!opts.configPath && !opts.scope) {
      if (interactive && typeof askFn === 'function') {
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

    const resolveTargetInteractive = async (): Promise<{ ok: true } | { ok: false; code: number; msg: string }> => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          const resolved = resolveSingleTarget(opts, action);
          // Keep preview, consent and execution on the same target.
          if (resolved.autoPicked && resolved.agentKey) {
            opts.agent = resolved.agentKey;
            if (resolved.mcpOnly) opts.skipSkill = true;
          } else if (opts.agent === 'auto' && resolved.agentKey === 'universal') opts.agent = 'universal';
          return { ok: true };
        } catch (e) {
          if (e instanceof IntegrationError && ['SIZHI_AMBIGUOUS_AGENT', 'SIZHI_MCP_CLIENT'].includes(e.code)) {
            if (interactive && typeof askFn === 'function') {
              writeOut(e.code === 'SIZHI_MCP_CLIENT' ? '请选择要注册 MCP 的客户端：' : '请选择其中一个目标（只处理所选项）：');
              e.candidates.forEach((c, idx) => writeOut(`  ${idx + 1}) ${describeCandidate(c)}`));
              const ans = String(await askFn('请输入序号（直接回车或其他输入取消）：')).trim();
              const idx = Number(ans);
              if (Number.isInteger(idx) && idx >= 1 && idx <= e.candidates.length) {
                const choice = e.candidates[idx - 1];
                if (e.code === 'SIZHI_MCP_CLIENT') opts.mcpClient = choice.agentKey;
                else {
                  opts.agent = choice.agentKey;
                  if (choice.mcpOnly) opts.skipSkill = true;
                }
                continue;
              }
              return { ok: false, code: 1, msg: '已取消，未做任何改动。' };
            }
            return { ok: false, code: e.exitCode || 1, msg: e.message };
          }
          return { ok: false, code: e instanceof IntegrationError ? e.exitCode : 1, msg: messageOf(e) };
        }
      }
      return { ok: false, code: 1, msg: '目标选择未确定，已取消。' };
    };

    if (action === 'install') opts.optionalMcp = true;
    const targetCheck = await resolveTargetInteractive();
    if (!targetCheck.ok) return fail(targetCheck.code, targetCheck.msg);

    let saveReports: string | undefined;
    if (action === 'install') {
      if (interactive && askFn && !planInstall(opts).receiptFound) {
        if (!opts.skipSkill && !opts.withMcp && !isUniversalAlias(opts.agent)) {
          opts.withMcp = isYesAnswer(String(await askFn('默认使用 CLI 和 Skill。需要额外注册 MCP 吗？[y/N] ')).trim());
          if (opts.withMcp) {
            const selected = await resolveTargetInteractive();
            if (!selected.ok) return fail(selected.code, selected.msg);
          }
        }
        if (readPreferences().saveReports === undefined) {
          const answer = String(await askFn('本地保存的完整报告可能含卷宗原话。关闭后单次 CLI 退出无法按编号回查，可用原输入重算。用 sizhi report clean --dry-run 预览清理范围。允许本机保存吗？[y/N] ')).trim();
          saveReports = isYesAnswer(answer) ? 'on' : 'off';
        }
      }
    }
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
      if (initialPlan.entryAction === 'keep-external' && interactive && askFn) {
        const answer = await askFn('已有相同的 MCP 条目。允许司直接管并在以后升级或卸载该条目吗？[y/N] ');
        opts.adoptExistingMcp = isYesAnswer(answer);
      }
      let allowOverwrite = Boolean(opts.force);
      if (initialPlan.hasConflicts && !allowOverwrite) {
        if (interactive && typeof askFn === 'function') {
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
      if (!interactive && !opts.yes) {
        const p = planInstall(opts);
        if (opts.json) writeOut(JSON.stringify({ ok: false, action, requiresYes: true, plan: pSummary(p), error: '非交互环境执行必须显式传 --yes' }, null, 2));
        else writeOut(`${formatPlanText(p)}\n非交互环境执行安装必须显式加 --yes 确认（可先加 --dry-run 预览）。本次未做任何写入。`);
        return 1;
      }
      if (interactive && typeof askFn === 'function') {
        writeOut(formatPlanText(planInstall({ ...opts })));
        const ans = String(await askFn('确认执行上述安装？输入 y 确认（默认取消）：')).trim();
        if (!isYesAnswer(ans)) return fail(1, '已取消安装，未做任何改动。');
      }
      const res = installAgentIntegration({ ...opts, overwriteApproved: allowOverwrite });
      if (saveReports) setReportPolicy('save-reports', saveReports);
      writeOut(opts.json ? JSON.stringify(res, null, 2) : formatResultText(res));
      return 0;
    }

    let removeModifiedChoice = Boolean(opts.force);
    if (interactive && typeof askFn === 'function') {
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
    } else if (!interactive && !opts.yes) {
      const p = planUninstall(opts);
      if (opts.json) writeOut(JSON.stringify({ ok: false, action, requiresYes: true, plan: uSummary(p, opts.force), error: '非交互环境执行必须显式传 --yes' }, null, 2));
      else writeOut(`${formatPlanText(p, Boolean(opts.force))}\n非交互环境执行卸载必须显式加 --yes 确认（可先加 --dry-run 预览）。本次未做任何改动。`);
      return 1;
    }

    const res = uninstallAgentIntegration({ ...opts, removeModified: removeModifiedChoice });
    writeOut(opts.json ? JSON.stringify(res, null, 2) : formatResultText(res));
    return 0;
  } catch (e) {
    const msg = messageOf(e);
    const code = e instanceof IntegrationError ? e.exitCode : 1;
    const optsJson = argv.includes('--json');
    if (optsJson) writeOut(JSON.stringify({ ok: false, action, error: msg, code: e instanceof Error && 'code' in e ? e.code : 'ERROR' }, null, 2));
    else writeErr(`执行失败：${msg}`);
    return code;
  } finally {
    if (rl) rl.close();
  }
}

function optsWantsJson(argv: string[]) {
  return Array.isArray(argv) && argv.includes('--json');
}

function pSummary(p: ReturnType<typeof planInstall>) {
  return {
    plan: true, action: p.action, scopeLabel: p.scopeLabel, agentLabel: p.agentLabel, configPath: p.records.skillOnly ? null : p.configPath, skillDir: p.skillDir,
    configKey: p.configKey, command: p.command, args: p.args, entryAction: p.entryAction, conflicts: p.conflicts,
  };
}

function uSummary(p: ReturnType<typeof planUninstall>, clearModified = false) {
  return {
    plan: true, action: p.action, scopeLabel: p.scopeLabel, agentLabel: p.agentLabel, configPath: p.records.skillOnly ? null : p.configPath, configKey: p.configKey,
    skillDir: p.skillDir, entryPresent: p.entryPresent, entryState: p.entryState, modifiedCandidates: p.modifiedCandidates,
    modifiedPolicy: clearModified ? 'clear' : 'keep',
  };
}
