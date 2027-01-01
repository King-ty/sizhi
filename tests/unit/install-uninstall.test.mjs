import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installAgentIntegration,
  uninstallAgentIntegration,
  planInstall,
  planUninstall,
  runInstallCli,
} from '../../cli/install.mjs';

function setupTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-install-test-'));
  const fakeExe = path.join(dir, 'bin-v1', 'sizhi');
  const fakeExe2 = path.join(dir, 'bin-v2', 'sizhi');
  fs.mkdirSync(path.dirname(fakeExe), { recursive: true });
  fs.mkdirSync(path.dirname(fakeExe2), { recursive: true });
  fs.writeFileSync(fakeExe, '#!/bin/sh\necho fake-sizhi-v1\n', 'utf8');
  fs.writeFileSync(fakeExe2, '#!/bin/sh\necho fake-sizhi-v2\n', 'utf8');
  fs.chmodSync(fakeExe, 0o755);
  fs.chmodSync(fakeExe2, 0o755);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, fakeExe, fakeExe2, fakeHome: path.join(dir, 'fake-home') };
}

function collectIo(overrides = {}) {
  let out = '';
  let err = '';
  const io = {
    isTTY: false,
    stdout: { write: (s) => { out += s; return true; } },
    stderr: { write: (s) => { err += s; return true; } },
    ...overrides,
  };
  return { io, getOut: () => out, getErr: () => err };
}

test('install/uninstall 基础闭环：3 个示例齐全、保留其他配置、幂等、安装记录正确', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const configPath = path.join(dir, 'cfg', 'mcp.json');
  const skillDir = path.join(dir, 'skills');
  const originalObj = { mcpServers: { otherTool: { command: '/usr/bin/other', args: ['x'] } }, theme: 'dark' };
  const originalRaw = JSON.stringify(originalObj, null, 2) + '\n';
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, originalRaw);

  const r1 = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
  assert.equal(r1.ok, true);
  assert.equal(r1.configChanged, true);
  assert.equal(r1.createdConfigFile, undefined);
  const after1 = fs.readFileSync(configPath, 'utf8');
  const parsed1 = JSON.parse(after1);
  assert.equal(parsed1.mcpServers.sizhi.command, fakeExe);
  assert.equal(parsed1.mcpServers.sizhi.args[0], 'mcp');
  assert.deepEqual(parsed1.mcpServers.otherTool, { command: '/usr/bin/other', args: ['x'] });
  assert.equal(parsed1.theme, 'dark');
  assert.ok(fs.existsSync(path.join(skillDir, 'legal-verifier', 'SKILL.md')));
  for (const ex of ['selfcheck.example.json', 'selfcheck.reject.example.json', 'selfcheck.elimination.example.json']) {
    assert.ok(fs.existsSync(path.join(skillDir, 'legal-verifier', 'examples', ex)), `缺少示例 ${ex}`);
  }

  const receipt = JSON.parse(fs.readFileSync(`${configPath}.sizhi-install.json`, 'utf8'));
  assert.equal(receipt.createdConfigFile, false);
  assert.equal(receipt.configKey, 'mcpServers');
  assert.ok(receipt.skillFiles['SKILL.md']);
  assert.ok(receipt.skillFiles['examples/selfcheck.elimination.example.json']);
  assert.equal(r1.backupPaths.length, 1);
  assert.ok(r1.backupPaths[0].includes('.sizhi-bak-'));
  assert.equal(fs.readFileSync(r1.backupPaths[0], 'utf8'), originalRaw);

  const r2 = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
  assert.equal(r2.changed, false, '完全相同的二次安装应幂等无变化');
  assert.equal(r2.configChanged, false, '幂等二次安装 configChanged 为 false，摘要应显示无变化');
  assert.equal(fs.readFileSync(configPath, 'utf8'), after1);
  assert.equal(r2.backupPaths.length, 0, '幂等无改动不写新备份');

  const u = uninstallAgentIntegration({ configPath, skillDir });
  assert.equal(u.ok, true);
  assert.equal(u.removedEntry, true);
  assert.equal(u.keptCount, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), originalObj);
  assert.equal(fs.readFileSync(configPath, 'utf8'), originalRaw, '未改动场景恢复原格式字节');
  assert.equal(fs.existsSync(`${configPath}.sizhi-install.json`), false, '全部清完后删除安装记录');
  assert.equal(fs.existsSync(path.join(skillDir, 'legal-verifier', 'SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(skillDir, 'legal-verifier', 'examples')), false);
  assert.ok(fs.existsSync(r1.backupPaths[0]), '时间戳备份在卸载后仍保留不删');
});

test('回执认领升级：换新版二进制路径重装无需 --force，createdConfigFile 沿用首次记录', (t) => {
  const { dir, fakeExe, fakeExe2 } = setupTemp(t);
  const configPath = path.join(dir, 'newcfg.json');
  const skillDir = path.join(dir, 'sk');
  const r1 = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
  assert.equal(r1.ok, true);

  const r2 = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe2 });
  assert.equal(r2.ok, true);
  assert.equal(r2.configKey && JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.sizhi.command, fakeExe2);
  assert.ok(r2.notes.some((n) => n.includes('更新已有安装记录')));

  const receipt = JSON.parse(fs.readFileSync(`${configPath}.sizhi-install.json`, 'utf8'));
  assert.equal(receipt.createdConfigFile, true, '二次重装不得把 createdConfigFile 覆盖成 false');

  const u = uninstallAgentIntegration({ configPath, skillDir });
  assert.equal(u.deletedConfigFile, true, '首次由 install 新建且卸载后已空的文件应删除');
  assert.equal(fs.existsSync(configPath), false);
});

test('同名冲突保护：来历不明的 sizhi 条目或已有同名 Skill 默认拒绝覆盖，--force 才覆盖且先备份', (t) => {
  const { dir, fakeExe, fakeExe2 } = setupTemp(t);
  const configPath = path.join(dir, 'mcp.json');
  const skillDir = path.join(dir, 'skills');
  const preRaw = JSON.stringify({ mcpServers: { sizhi: { command: '/usr/bin/other-sizhi', args: ['serve'] } } }, null, 2) + '\n';
  fs.writeFileSync(configPath, preRaw);
  fs.mkdirSync(path.join(skillDir, 'legal-verifier'), { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'legal-verifier', 'SKILL.md'), '用户自己写的笔记', 'utf8');

  assert.throws(
    () => installAgentIntegration({ configPath, skillDir, executablePath: fakeExe }),
    (e) => e.code === 'SIZHI_CONFLICT' && e.message.includes('拒绝'),
  );
  assert.equal(fs.readFileSync(configPath, 'utf8'), preRaw, '冲突拒绝时配置文件字节不动');
  assert.equal(fs.readFileSync(path.join(skillDir, 'legal-verifier', 'SKILL.md'), 'utf8'), '用户自己写的笔记');
  assert.equal(fs.existsSync(`${configPath}.sizhi-install.json`), false, '冲突拒绝时不得留下半截安装记录');

  const rf = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe2, force: true });
  assert.equal(rf.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.sizhi.command, fakeExe2);
  assert.equal(rf.backupPaths.length, 2, '配置备份 + 被覆盖 Skill 备份各一份');
  const bakContents = rf.backupPaths.map((p) => fs.readFileSync(p, 'utf8'));
  assert.ok(bakContents.includes(preRaw));
  assert.ok(bakContents.includes('用户自己写的笔记'));
});

test('卸载改动项两档：默认保留被改过的 Skill 和配置条目并输出信息，--force 走清除档但保留他人新加条目', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const configPath = path.join(dir, 'mcp.json');
  const skillDir = path.join(dir, 'skills');
  installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });

  const editedCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  editedCfg.mcpServers.sizhi.args = ['mcp', '--offline'];
  editedCfg.mcpServers.otherAddedLater = { command: '/bin/echo', args: [] };
  fs.writeFileSync(configPath, JSON.stringify(editedCfg, null, 2) + '\n');
  const skPath = path.join(skillDir, 'legal-verifier', 'SKILL.md');
  fs.appendFileSync(skPath, '\n用户加了一行自己的笔记\n', 'utf8');

  const u1 = uninstallAgentIntegration({ configPath, skillDir });
  assert.equal(u1.ok, true);
  assert.equal(u1.removedEntry, false, '被改过的配置条目默认保留');
  assert.equal(u1.keptCount, 2, '改过的配置条目和改过的 SKILL.md 共 2 项保留');
  assert.ok(u1.keptItems.some((k) => k.kind === 'config'));
  assert.ok(u1.keptItems.some((k) => k.kind === 'skill' && k.label.includes('SKILL.md')));
  assert.equal(u1.removedFiles.length, 3, '未改动的 3 个示例应正常删除');
  assert.ok(fs.existsSync(skPath), '改过的 SKILL.md 保留');
  const after1 = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(after1.mcpServers.sizhi.args, ['mcp', '--offline']);
  assert.deepEqual(after1.mcpServers.otherAddedLater, { command: '/bin/echo', args: [] });

  const u2 = uninstallAgentIntegration({ configPath, skillDir, force: true });
  assert.equal(u2.removedEntry, true);
  assert.equal(u2.keptCount, 0);
  assert.equal(u2.deletedConfigFile, false);
  assert.equal(fs.existsSync(skPath), false);
  const after2 = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(after2.mcpServers.sizhi, undefined);
  assert.deepEqual(after2.mcpServers.otherAddedLater, { command: '/bin/echo', args: [] }, '其他配置永远保留');
});

test('配置文件删除规则：装前已有的文件即使清空也绝不删除；无回执时绝不硬删无记录 sizhi 项', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const cfgPre = path.join(dir, 'pre.json');
  fs.writeFileSync(cfgPre, '{}');
  installAgentIntegration({ configPath: cfgPre, skillDir: path.join(dir, 'sk1'), executablePath: fakeExe });
  const u1 = uninstallAgentIntegration({ configPath: cfgPre, skillDir: path.join(dir, 'sk1') });
  assert.equal(u1.deletedConfigFile, false);
  assert.equal(fs.existsSync(cfgPre), true, '装前已存在的空文件卸载后仍保留');
  assert.deepEqual(JSON.parse(fs.readFileSync(cfgPre, 'utf8')), {});

  const cfgManual = path.join(dir, 'manual.json');
  fs.writeFileSync(cfgManual, JSON.stringify({ mcpServers: { sizhi: { command: '/my/custom/tool' } } }, null, 2) + '\n');
  const u2 = uninstallAgentIntegration({ configPath: cfgManual, skillDir: path.join(dir, 'sk2') });
  assert.equal(u2.removedEntry, false, '无安装记录时默认不把陌生 sizhi 条目当自己的删掉');
  assert.equal(u2.keptCount, 1);
  const u2f = uninstallAgentIntegration({ configPath: cfgManual, skillDir: path.join(dir, 'sk2'), force: true });
  assert.equal(u2f.removedEntry, true, '--force 后可清除无记录项');
  assert.equal(fs.existsSync(cfgManual), true, '非本次创建的配置文件即使清空也不删');
});

test('范围与路径：user/project/显式 config 互斥校验、跨平台默认路径正确、Claude Desktop 拒绝 project', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const fakeHome = path.join(dir, 'home');
  assert.throws(() => installAgentIntegration({ executablePath: fakeExe }), /未指定目标范围/);
  assert.throws(() => installAgentIntegration({ configPath: path.join(dir, 'a.json'), scope: 'user', agent: 'cursor', executablePath: fakeExe }), /--config 与 --scope 不能同时指定/);
  assert.throws(() => installAgentIntegration({ scope: 'project', agent: 'claude-desktop', executablePath: fakeExe }), /不支持 --scope project/);

  const cur = installAgentIntegration({ scope: 'project', projectDir: path.join(dir, 'proj'), agent: 'cursor', executablePath: fakeExe });
  assert.equal(cur.configPath, path.join(dir, 'proj', '.cursor', 'mcp.json'));
  assert.equal(cur.configKey, 'mcpServers');
  uninstallAgentIntegration({ scope: 'project', projectDir: path.join(dir, 'proj'), agent: 'cursor' });

  const cc = installAgentIntegration({ scope: 'project', projectDir: path.join(dir, 'proj2'), agent: 'claude-code', executablePath: fakeExe });
  assert.equal(cc.configPath, path.join(dir, 'proj2', '.mcp.json'), 'Claude Code 项目级配置应为 .mcp.json');
  uninstallAgentIntegration({ scope: 'project', projectDir: path.join(dir, 'proj2'), agent: 'claude-code' });

  const vsUser = planInstall({ scope: 'user', agent: 'vscode', homeDir: fakeHome, platform: 'win32', processEnv: { APPDATA: path.join(fakeHome, 'AppData', 'Roaming') }, executablePath: fakeExe });
  assert.equal(vsUser.configPath, path.join(fakeHome, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'));
  assert.equal(vsUser.configKey, 'servers');
  assert.equal(vsUser.configPath.includes('Library'), false);

  const vsLin = planInstall({ scope: 'user', agent: 'vscode', homeDir: fakeHome, platform: 'linux', processEnv: { XDG_CONFIG_HOME: path.join(fakeHome, 'xdg') }, executablePath: fakeExe });
  assert.equal(vsLin.configPath, path.join(fakeHome, 'xdg', 'Code', 'User', 'mcp.json'));
  assert.equal(vsLin.configPath.includes('Library'), false);

  const cdWin = planInstall({ scope: 'user', agent: 'claude-desktop', homeDir: fakeHome, platform: 'win32', processEnv: { APPDATA: path.join(fakeHome, 'Roaming') }, executablePath: fakeExe });
  assert.equal(cdWin.configPath, path.join(fakeHome, 'Roaming', 'Claude', 'claude_desktop_config.json'));
  const cdLin = planInstall({ scope: 'user', agent: 'claude-desktop', homeDir: fakeHome, platform: 'linux', processEnv: {}, executablePath: fakeExe });
  assert.equal(cdLin.configPath, path.join(fakeHome, '.config', 'Claude', 'claude_desktop_config.json'));
});

test('VS Code servers 键与格式保留：CRLF 与 4 空格缩进、servers.sizhi 只动该键', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const cfg = path.join(dir, 'vscode-mcp.json');
  const skillDir = path.join(dir, 'sk');
  const raw = '{\r\n    "servers": {\r\n        "other": { "command": "/usr/bin/other" }\r\n    },\r\n    "inputs": []\r\n}\r\n';
  fs.writeFileSync(cfg, raw);
  installAgentIntegration({ configPath: cfg, skillDir, configKey: 'servers', executablePath: fakeExe });
  const afterInstall = fs.readFileSync(cfg, 'utf8');
  assert.ok(afterInstall.includes('\r\n'), 'CRLF 行尾保留');
  assert.ok(afterInstall.includes('\r\n    "servers"'), '4 空格缩进保留');
  assert.ok(afterInstall.includes('\r\n        "sizhi"') || afterInstall.includes('"sizhi"'), 'servers.sizhi 已写入');
  assert.ok(afterInstall.indexOf('"sizhi"') > afterInstall.indexOf('"servers"') && afterInstall.indexOf('"sizhi"') < afterInstall.indexOf('"inputs"'));
  uninstallAgentIntegration({ configPath: cfg, skillDir, configKey: 'servers' });
  const afterUninst = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.deepEqual(afterUninst, JSON.parse(raw));
});

test('auto 模式防呆：多个候选时不擅自多选、0 个候选时不擅自新建；--no-skill 不动任何 Skill', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(path.join(proj, '.cursor'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { sizhi: { command: '/fake/cursor' } } }));
  fs.writeFileSync(path.join(proj, '.vscode', 'mcp.json'), JSON.stringify({ servers: { sizhi: { command: '/fake/vscode' } } }));

  assert.throws(() => planUninstall({ scope: 'project', projectDir: proj, agent: 'auto' }), (e) => e.code === 'SIZHI_AMBIGUOUS_AGENT');

  const emptyProj = path.join(dir, 'empty-proj');
  assert.throws(() => planInstall({ scope: 'project', projectDir: emptyProj, agent: 'auto', executablePath: fakeExe }), /auto 模式不擅自新建/);

  const markerSkill = path.join(proj, 'custom-skill');
  fs.mkdirSync(path.join(markerSkill, 'legal-verifier'), { recursive: true });
  const skFile = path.join(markerSkill, 'legal-verifier', 'SKILL.md');
  fs.writeFileSync(skFile, '不要动我');
  const cfg = path.join(proj, 'explicit.json');
  installAgentIntegration({ configPath: cfg, skillDir: markerSkill, skipSkill: true, executablePath: fakeExe });
  assert.equal(fs.existsSync(cfg + '.sizhi-install.json') && fs.readFileSync(cfg + '.sizhi-install.json', 'utf8').includes('"skillDir": null'), true);
  uninstallAgentIntegration({ configPath: cfg, skillDir: markerSkill, skipSkill: true });
  assert.equal(fs.readFileSync(skFile, 'utf8'), '不要动我', '--no-skill 卸载不得触碰任何 Skill 文件');
});

test('Skill 示例 fail-closed：示例文件缺失时拒绝安装且不写半成品', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const emptyRoot = path.join(dir, 'empty-root');
  fs.mkdirSync(emptyRoot, { recursive: true });
  const configPath = path.join(dir, 'cfg.json');
  assert.throws(
    () => installAgentIntegration({ configPath, executablePath: fakeExe, skillContent: '自定义 SKILL 文本', skillExamples: {}, root: emptyRoot }),
    /Skill 示例文件缺失/,
  );
  assert.equal(fs.existsSync(configPath), false);
});

test('CLI 契约：--dry-run 零落盘；非交互无 --yes 拒绝写入；带 --yes 成功；--json 输出纯可解析 JSON', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const cfg = path.join(dir, 'cli.json');
  const sk = path.join(dir, 'cli-sk');

  const dry = collectIo();
  const dryRc = await runInstallCli(['--with-mcp', '--config', cfg, '--skill-dir', sk, '--executable', fakeExe, '--dry-run', '--json'], 'install', dry.io);
  assert.equal(dryRc, 0);
  const dryJson = JSON.parse(dry.getOut());
  assert.equal(dryJson.plan, true);
  assert.equal(fs.existsSync(cfg), false, '--dry-run 不得创建配置文件');
  assert.equal(fs.existsSync(sk), false, '--dry-run 不得创建 Skill 目录');

  const noYes = collectIo();
  const noYesRc = await runInstallCli(['--with-mcp', '--config', cfg, '--skill-dir', sk, '--executable', fakeExe], 'install', noYes.io);
  assert.equal(noYesRc, 1);
  assert.ok(noYes.getOut().includes('--yes'));
  assert.equal(fs.existsSync(cfg), false, '非交互缺 --yes 零写入');

  const yes = collectIo();
  const yesRc = await runInstallCli(['--with-mcp', '--config', cfg, '--skill-dir', sk, '--executable', fakeExe, '--yes', '--json'], 'install', yes.io);
  assert.equal(yesRc, 0);
  const yesJson = JSON.parse(yes.getOut());
  assert.equal(yesJson.ok, true);
  assert.ok(fs.existsSync(cfg));

  const uNoYes = collectIo();
  const uNoYesRc = await runInstallCli(['--config', cfg, '--skill-dir', sk], 'uninstall', uNoYes.io);
  assert.equal(uNoYesRc, 1);
  assert.ok(fs.existsSync(cfg), '非交互 uninstall 缺 --yes 不得卸载');

  const uDry = collectIo();
  assert.equal(await runInstallCli(['--config', cfg, '--skill-dir', sk, '--dry-run'], 'uninstall', uDry.io), 0);
  assert.equal(JSON.parse(fs.readFileSync(cfg, 'utf8')).mcpServers.sizhi.command, fakeExe, 'uninstall --dry-run 不改配置');

  const uYes = collectIo();
  assert.equal(await runInstallCli(['--config', cfg, '--skill-dir', sk, '--yes', '--json'], 'uninstall', uYes.io), 0);
  assert.equal(fs.existsSync(cfg), false, '本次新建且卸载后已空的配置应删除');
});

test('CLI 卸载锁定单一目标：auto 多候选报错不批量卸，指定一个项目只卸该项目不碰其他配置', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const projA = path.join(dir, 'projA');
  const projB = path.join(dir, 'projB');
  installAgentIntegration({ scope: 'project', projectDir: projA, agent: 'cursor', executablePath: fakeExe });
  installAgentIntegration({ scope: 'project', projectDir: projB, agent: 'cursor', executablePath: fakeExe });
  installAgentIntegration({ scope: 'project', projectDir: projB, agent: 'vscode', executablePath: fakeExe });

  const amb = collectIo();
  const ambRc = await runInstallCli(['--scope', 'project', '--project-dir', projB, '--agent', 'auto', '--yes'], 'uninstall', amb.io);
  assert.equal(ambRc, 1);
  assert.ok(amb.getErr().includes('--agent auto'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(projB, '.cursor', 'mcp.json'), 'utf8')).mcpServers.sizhi);
  assert.ok(JSON.parse(fs.readFileSync(path.join(projB, '.vscode', 'mcp.json'), 'utf8')).servers.sizhi);

  const one = collectIo();
  const oneRc = await runInstallCli(['--scope', 'project', '--project-dir', projA, '--agent', 'cursor', '--yes'], 'uninstall', one.io);
  assert.equal(oneRc, 0);
  assert.equal(fs.existsSync(path.join(projA, '.cursor', 'mcp.json')), false, '本次新建且已空的配置文件卸载后应删除');
  assert.ok(JSON.parse(fs.readFileSync(path.join(projB, '.cursor', 'mcp.json'), 'utf8')).mcpServers.sizhi, '其他项目配置绝不受影响');
});

test('CLI 交互确认：缺 scope 先问范围、同名冲突询问是否覆盖、卸载改动项询问保留还是清除，取消则零改动', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  withTempPrefs(t);
  const proj = path.join(dir, 'iproj');
  const answers = ['n', 'n'];
  const ttyInstall = collectIo({ isTTY: true, ask: async () => answers.shift() });
  const cfgPath = path.join(proj, '.cursor', 'mcp.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: { sizhi: { command: '/old/other' } } }));

  const rc1 = await runInstallCli(['--with-mcp', '--scope', 'project', '--project-dir', proj, '--agent', 'cursor', '--executable', fakeExe], 'install', ttyInstall.io);
  assert.equal(rc1, 1, '冲突覆盖问题答非 y 应取消');
  assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.sizhi.command, '/old/other');

  const ans2 = ['n', 'y', 'y'];
  const tty2 = collectIo({ isTTY: true, ask: async () => ans2.shift() });
  const rc2 = await runInstallCli(['--with-mcp', '--config', cfgPath, '--executable', fakeExe], 'install', tty2.io);
  assert.equal(rc2, 0, '交互确认覆盖并确认执行应成功');
  assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.sizhi.command, fakeExe);

  const skFile = path.join(path.dirname(cfgPath), 'sizhi-skills', 'legal-verifier', 'SKILL.md');
  fs.appendFileSync(skFile, 'modified');
  const ans3 = ['r', 'y'];
  const tty3 = collectIo({ isTTY: true, ask: async () => ans3.shift() });
  const rc3 = await runInstallCli(['--config', cfgPath], 'uninstall', tty3.io);
  assert.equal(rc3, 0);
  assert.ok(fs.existsSync(skFile), '交互选 r 后改动过的 SKILL.md 保留');
  assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers?.sizhi, undefined);

  const ans4 = ['n'];
  const tty4 = collectIo({ isTTY: true, ask: async () => ans4.shift() });
  const rc4 = await runInstallCli(['--config', cfgPath, '--force'], 'uninstall', tty4.io);
  assert.equal(rc4, 1, '最终确认输入 n 取消卸载');
  assert.ok(fs.existsSync(skFile), '取消卸载不动任何文件');
});

test('卸载自定义 skill-dir 找回：install 用自定义 --skill-dir 后，uninstall 只传 --config 也能从安装记录找回目录清理', (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const cfg = path.join(dir, 'custom-skill-test', 'mcp.json');
  const customSk = path.join(dir, 'totally-custom-skills-dir');
  installAgentIntegration({ configPath: cfg, skillDir: customSk, executablePath: fakeExe });
  assert.ok(fs.existsSync(path.join(customSk, 'legal-verifier', 'SKILL.md')));

  const u = uninstallAgentIntegration({ configPath: cfg });
  assert.equal(u.ok, true);
  assert.equal(u.removedFiles.length, 4, '只传 --config 也应通过安装记录找回自定义 Skill 目录并清理 4 个文件');
  assert.equal(fs.existsSync(path.join(customSk, 'legal-verifier')), false);
});

test('CLI 参数非法与非法 JSON 配置：退出码 2 且不写文件', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const badFlag = collectIo();
  assert.equal(await runInstallCli(['--bogus-flag', '--yes'], 'install', badFlag.io), 2);

  const badJsonFile = path.join(dir, 'bad.json');
  fs.writeFileSync(badJsonFile, '{ invalid json', 'utf8');
  const badJson = collectIo();
  assert.equal(await runInstallCli(['--with-mcp', '--config', badJsonFile, '--executable', fakeExe, '--yes'], 'install', badJson.io), 2);
  assert.equal(fs.readFileSync(badJsonFile, 'utf8'), '{ invalid json');
  const cdProj = collectIo();
  assert.equal(await runInstallCli(['--with-mcp', '--scope', 'project', '--project-dir', dir, '--agent', 'claude-desktop', '--executable', fakeExe, '--yes'], 'install', cdProj.io), 2);
  assert.equal(fs.existsSync(path.join(dir, '.claude.json')), false);
});

test('安装路径为空、配置组格式不合法或安装记录缺项时不误写', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const configPath = path.join(dir, 'target.json');
  const { io } = collectIo();
  assert.equal(await runInstallCli(['--with-mcp', '--config', ' ', '--executable', fakeExe, '--yes'], 'install', io), 2);
  const opts = { configPath, executablePath: fakeExe, skipSkill: true };
  const prior = JSON.stringify({ mcpServers: null });
  fs.writeFileSync(configPath, prior);
  assert.throws(() => installAgentIntegration(opts), e => e.code === 'SIZHI_CONFIG_INVALID');
  assert.equal(fs.readFileSync(configPath, 'utf8'), prior);
  assert.equal(fs.existsSync(configPath + '.sizhi-install.json'), false);

  fs.writeFileSync(configPath, '{}');
  const installed = installAgentIntegration(opts);
  assert.equal(installed.skillDir, null);
  assert.deepEqual(installed.skillFiles, []);
  const unchanged = fs.readFileSync(configPath, 'utf8');
  fs.writeFileSync(installed.receiptPath, JSON.stringify({ version: 1, configKey: 'mcpServers', createdConfigFile: 'false' }));
  assert.ok(planUninstall(opts).receiptWarning);
  assert.equal(uninstallAgentIntegration(opts).removedEntry, false);
  assert.equal(fs.readFileSync(configPath, 'utf8'), unchanged);
});

test('首次 CLI 安装只放 Skill，不读写已有 MCP 文件，升级可加装', async t => {
  const { dir, fakeExe } = setupTemp(t);
  const cfg = path.join(dir, 'standalone.json');
  fs.writeFileSync(cfg, '{"other":true}');
  const args = ['--config', cfg, '--skill-dir', path.join(dir, 'only'), '--executable', fakeExe, '--yes'];
  const run = (action, extra = []) => runInstallCli([...args, ...extra], action, collectIo().io);
  assert.equal(await run('install'), 0);
  assert.equal(fs.readFileSync(cfg, 'utf8'), '{"other":true}');
  assert.ok(fs.existsSync(path.join(dir, 'only', 'legal-verifier', 'SKILL.md')));
  assert.equal(await run('install', ['--with-mcp']), 0);
  assert.equal(await run('install'), 0);
  assert.equal(JSON.parse(fs.readFileSync(cfg)).mcpServers.sizhi.command, fakeExe);
  assert.equal(await run('uninstall'), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg)), { other: true });
});

test('首次交互默认只装 Skill，写盘另询，取消不写入，卸载不动其他 MCP', async t => {
  const { dir, fakeExe } = setupTemp(t);
  const cfg = path.join(dir, 'prior.json'), prev = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = path.join(dir, 'preferences');
  t.after(() => { if (prev === undefined) delete process.env.SIZHI_CONFIG_DIR; else process.env.SIZHI_CONFIG_DIR = prev; });
  const prior = '{"mcpServers":{"sizhi":{"command":"external"}}}';
  fs.writeFileSync(cfg, prior);
  const args = ['--config', cfg, '--skill-dir', path.join(dir, 'skills'), '--executable', fakeExe];
  const answers = ['', '', 'n', '', 'y', 'y'];
  const io = collectIo({ isTTY: true, ask: async () => answers.shift() }).io;
  assert.equal(await runInstallCli(args, 'install', io), 1);
  assert.equal(fs.existsSync(process.env.SIZHI_CONFIG_DIR), false);
  assert.equal(await runInstallCli(args, 'install', io), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.SIZHI_CONFIG_DIR, 'preferences.json'))).saveReports, true);
  assert.equal(await runInstallCli([...args, '--yes', '--force'], 'uninstall', collectIo().io), 0);
  assert.equal(fs.readFileSync(cfg, 'utf8'), prior);
});

function makePromptAsker(map) {
  const asked = [];
  const ask = async (q) => {
    asked.push(String(q));
    for (const [needle, reply] of map) {
      if (String(q).includes(needle)) return typeof reply === 'function' ? reply(asked.length) : reply;
    }
    throw new Error(`交互测试遇到未预期的提问：${q}`);
  };
  return { ask, asked };
}

function withTempPrefs(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-test-prefs-'));
  const prev = process.env.SIZHI_CONFIG_DIR;
  process.env.SIZHI_CONFIG_DIR = path.join(dir, 'prefs');
  t.after(() => {
    if (prev === undefined) delete process.env.SIZHI_CONFIG_DIR;
    else process.env.SIZHI_CONFIG_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, prefsDir: process.env.SIZHI_CONFIG_DIR };
}

test('第 75 项补齐：交互选择加装 MCP（答 y）写入 MCP 与 Skill，偏好按选择写入，问句恰好三问', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const { prefsDir } = withTempPrefs(t);
  const cfg = path.join(dir, 'mcp.json');
  const sk = path.join(dir, 'skills');
  const { ask, asked } = makePromptAsker([
    ['需要额外注册 MCP', 'y'],
    ['允许本机保存吗', 'y'],
    ['确认执行上述安装', 'y'],
  ]);
  const io = collectIo({ isTTY: true, ask }).io;
  const rc = await runInstallCli(['--config', cfg, '--skill-dir', sk, '--executable', fakeExe], 'install', io);
  assert.equal(rc, 0);
  assert.equal(asked.length, 3, `应恰好询问加装 MCP、报告保存与执行确认三问，实问：${JSON.stringify(asked)}`);
  const written = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.equal(written.mcpServers.sizhi.command, fakeExe);
  assert.ok(fs.existsSync(path.join(sk, 'legal-verifier', 'SKILL.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(prefsDir, 'preferences.json'), 'utf8')).saveReports, true);
});

test('第 75 项补齐：交互答 y 选加装 MCP 与保存报告但最后确认取消，配置/Skill/偏好全部零写入', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  const { prefsDir } = withTempPrefs(t);
  const cfg = path.join(dir, 'prior-mcp.json');
  const sk = path.join(dir, 'skills-cancel');
  const prior = '{"mcpServers":{"other":{"command":"keep-me"}}}\n';
  fs.writeFileSync(cfg, prior);
  const { ask, asked } = makePromptAsker([
    ['需要额外注册 MCP', 'y'],
    ['允许本机保存吗', 'y'],
    ['确认执行上述安装', 'n'],
  ]);
  const io = collectIo({ isTTY: true, ask }).io;
  const rc = await runInstallCli(['--config', cfg, '--skill-dir', sk, '--executable', fakeExe], 'install', io);
  assert.equal(rc, 1);
  assert.equal(asked.length, 3);
  assert.equal(fs.readFileSync(cfg, 'utf8'), prior, '取消安装不得改动原 MCP 配置文件');
  assert.equal(fs.existsSync(sk), false, '取消安装不得写入 Skill 目录');
  assert.equal(fs.existsSync(prefsDir), false, '取消安装不得提前写入保存报告偏好');
});

test('第 75 项补齐：只装过 Skill 的回执升级不自动加 MCP 且不重复询问，显式 --with-mcp 才加装', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  withTempPrefs(t);
  const cfg = path.join(dir, 'skill-only.json');
  const sk = path.join(dir, 'skill-only-sk');
  const baseArgs = ['--config', cfg, '--skill-dir', sk, '--executable', fakeExe];
  const snapCfg = () => (fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8') : null);
  assert.equal(await runInstallCli([...baseArgs, '--yes'], 'install', collectIo().io), 0);
  const afterFirst = snapCfg();
  assert.ok(afterFirst === null || !JSON.parse(afterFirst).mcpServers?.sizhi, '只装 Skill 时配置中不得出现 sizhi MCP 条目');
  assert.ok(fs.existsSync(path.join(sk, 'legal-verifier', 'SKILL.md')));

  // 再次交互安装（无 --yes）：已有安装回执，不再问 MCP/保存报告，也不自动添加 MCP
  const { ask, asked } = makePromptAsker([['确认执行上述安装', 'y']]);
  const rc = await runInstallCli(baseArgs, 'install', collectIo({ isTTY: true, ask }).io);
  assert.equal(rc, 0);
  assert.equal(asked.length, 1, `升级已装 Skill 时不应重复询问 MCP/保存偏好，实问：${JSON.stringify(asked)}`);
  assert.equal(snapCfg(), afterFirst, '仅 Skill 升级不得改动配置文件');

  // 显式参数加装后，后续默认升级保留 MCP
  assert.equal(await runInstallCli([...baseArgs, '--yes', '--with-mcp'], 'install', collectIo().io), 0);
  const withMcpRaw = fs.readFileSync(cfg, 'utf8');
  assert.equal(JSON.parse(withMcpRaw).mcpServers.sizhi.command, fakeExe);
  assert.equal(await runInstallCli([...baseArgs, '--yes'], 'install', collectIo().io), 0);
  assert.equal(fs.readFileSync(cfg, 'utf8'), withMcpRaw, '已装 MCP 的用户后续默认升级须保留 MCP 配置');
});

test('第 75 项补齐：已有非本工具管理的 MCP 配置，默认只装 Skill 字节级不动原配置；--no-skill 保留仅注册 MCP 兼容', async (t) => {
  const { dir, fakeExe } = setupTemp(t);
  withTempPrefs(t);
  const cfg = path.join(dir, 'external-mcp.json');
  const sk = path.join(dir, 'external-sk');
  const prior = '{"mcpServers":{"sizhi":{"command":"/user/own/sizhi","args":["mcp"]},"otherTool":{"command":"keep"}}}\n';
  fs.writeFileSync(cfg, prior);
  const baseArgs = ['--config', cfg, '--skill-dir', sk, '--executable', fakeExe];

  assert.equal(await runInstallCli([...baseArgs, '--yes'], 'install', collectIo().io), 0);
  assert.equal(fs.readFileSync(cfg, 'utf8'), prior, '默认安装 Skill 时即使存在同名外部 MCP 条目也不读写配置');
  assert.ok(fs.existsSync(path.join(sk, 'legal-verifier', 'SKILL.md')));

  // --no-skill 遇到外部同名 sizhi 冲突时，即使 --yes 也拒绝静默覆盖
  const sk2 = path.join(dir, 'skip-skill-target');
  const conflictRc = await runInstallCli(['--config', cfg, '--skill-dir', sk2, '--executable', fakeExe, '--no-skill', '--yes'], 'install', collectIo().io);
  assert.equal(conflictRc, 1, '外部同名 sizhi 条目未经 --force 不得被覆盖');
  assert.equal(fs.readFileSync(cfg, 'utf8'), prior, '冲突拒绝后原配置须字节级不变');

  // --no-skill 在无同名冲突配置上兼容旧用法：仅注册 MCP、跳过 Skill，其他 MCP 条目保留
  const cfg2 = path.join(dir, 'no-skill-clean.json');
  const cleanPrior = '{"mcpServers":{"otherTool":{"command":"keep"}}}\n';
  fs.writeFileSync(cfg2, cleanPrior);
  assert.equal(await runInstallCli(['--config', cfg2, '--skill-dir', sk2, '--executable', fakeExe, '--no-skill', '--yes'], 'install', collectIo().io), 0);
  const obj = JSON.parse(fs.readFileSync(cfg2, 'utf8'));
  assert.equal(obj.mcpServers.sizhi.command, fakeExe);
  assert.equal(obj.mcpServers.otherTool.command, 'keep');
  assert.equal(fs.existsSync(sk2), false, '--no-skill 不应写入 Skill 目录');
});

for (const flag of ['--with-mcp', '--no-skill']) {
  test(flag + ' 确定组件后首次交互仍单独询问报告保存，取消不写入，已有偏好不再询问', async t => {
    const { dir, fakeExe } = setupTemp(t);
    const { prefsDir } = withTempPrefs(t);
    const choice = flag === '--with-mcp' ? 'y' : 'n';
    const args = ['--executable', fakeExe, flag, '--config'];
    const cfg = path.join(dir, 'config.json');
    for (const confirmation of ['n', 'y']) {
      const { ask, asked } = makePromptAsker([['允许本机保存吗', choice], ['确认执行上述安装', confirmation]]);
      const rc = await runInstallCli([...args, cfg], 'install', collectIo({ isTTY: true, ask }).io);
      assert.equal(asked.length, 2);
      assert.match(asked[0], /卷宗原话.*clean --dry-run/);
      if (confirmation === 'n') {
        assert.equal(rc, 1);
        for (const name of [prefsDir, cfg, cfg + '.sizhi-install.json', path.join(dir, 'sizhi-skills')]) {
          assert.equal(fs.existsSync(name), false);
        }
      } else {
        assert.equal(rc, 0);
        assert.equal(JSON.parse(fs.readFileSync(path.join(prefsDir, 'preferences.json'))).saveReports, choice === 'y');
      }
    }
    const second = makePromptAsker([['确认执行上述安装', 'y']]);
    const next = collectIo({ isTTY: true, ask: second.ask });
    assert.equal(await runInstallCli([...args, path.join(dir, 'other', 'config.json')], 'install', next.io), 0);
    assert.equal(second.asked.length, 1);
  });
}

test('安装预览和脚本不提问，--yes 不允许自动保存报告或静默覆盖冲突', async t => {
  const { dir, fakeExe } = setupTemp(t);
  const { prefsDir } = withTempPrefs(t);
  const { ask, asked } = makePromptAsker([]);
  const io = collectIo({ isTTY: true, ask }).io;
  const cfg = path.join(dir, 'config.json');
  const args = ['--config', cfg, '--executable', fakeExe, '--with-mcp'];
  for (const flag of ['--yes', '--dry-run']) {
    assert.equal(await runInstallCli([flag], 'install', io), 2);
  }
  assert.equal(await runInstallCli([...args, '--dry-run'], 'install', io), 0);
  assert.equal(fs.existsSync(cfg), false);
  assert.equal(await runInstallCli([...args, '--yes'], 'install', io), 0);
  const changed = '{"mcpServers":{"sizhi":{"command":"custom"}}}';
  fs.writeFileSync(cfg, changed);
  assert.equal(await runInstallCli([...args, '--yes'], 'install', io), 1);
  assert.equal(fs.readFileSync(cfg, 'utf8'), changed);
  assert.deepEqual(asked, []);
  assert.equal(fs.existsSync(prefsDir), false);
});

for (const choice of ['yes', 'no', 'cancel', 'script', 'only-mcp']) {
  test('相同的手工 MCP 按明确授权管理，原配置字节不变 ' + choice, async t => {
    const { dir, fakeExe, fakeExe2 } = setupTemp(t);
    const { prefsDir } = withTempPrefs(t);
    fs.mkdirSync(prefsDir, { recursive: true });
    fs.writeFileSync(path.join(prefsDir, 'preferences.json'), '{"network":"offline","saveReports":false}');
    const cfg = path.join(dir, 'manual.json'), receipt = cfg + '.sizhi-install.json';
    const skillDir = path.join(dir, 'skills');
    const prior = '{"mcpServers": { "sizhi": {"args":["mcp"],"command":' + JSON.stringify(fakeExe) + '}, "other": {"x":1} }}';
    fs.writeFileSync(cfg, prior);
    const base = ['--config', cfg, '--skill-dir', skillDir, '--executable', fakeExe];
    const args = [...base, choice === 'only-mcp' ? '--no-skill' : '--with-mcp'];
    const script = ['script', 'only-mcp'].includes(choice);
    const prompts = makePromptAsker([['接管', choice === 'no' ? '' : 'y'], ['确认执行上述安装', choice === 'cancel' ? 'n' : 'y']]);
    const io = collectIo({ isTTY: true, ask: prompts.ask });
    const preview = collectIo({ isTTY: true, ask: prompts.ask });
    assert.equal(await runInstallCli([...args, '--dry-run', '--json'], 'install', preview.io), 0);
    assert.equal(JSON.parse(preview.getOut()).entryAction, 'keep-external');
    assert.equal(prompts.asked.length, 0);
    assert.equal(fs.existsSync(receipt), false);
    const rc = await runInstallCli(script ? [...args, '--yes'] : args, 'install', io.io);
    assert.equal(rc, choice === 'cancel' ? 1 : 0);
    assert.equal(prompts.asked.length, script ? 0 : 2);
    assert.equal(fs.readFileSync(cfg, 'utf8'), prior);
    assert.equal(fs.readdirSync(dir).some(s => s.includes('sizhi-bak')), false);
    if (choice === 'cancel' || choice === 'only-mcp') {
      assert.equal(fs.existsSync(receipt), false);
      assert.equal(fs.existsSync(skillDir), false);
      return;
    }
    const adopted = choice === 'yes';
    assert.equal(Boolean(JSON.parse(fs.readFileSync(receipt)).serverEntrySha256), adopted);
    const next = ['--config', cfg, '--skill-dir', skillDir, '--executable', fakeExe2, '--yes'];
    assert.equal(await runInstallCli(next, 'install', collectIo().io), 0);
    if (adopted) assert.equal(JSON.parse(fs.readFileSync(cfg)).mcpServers.sizhi.command, fakeExe2);
    else assert.equal(fs.readFileSync(cfg, 'utf8'), prior);
    assert.equal(await runInstallCli(['--config', cfg, '--yes'], 'uninstall', collectIo().io), 0);
    if (adopted) assert.deepEqual(JSON.parse(fs.readFileSync(cfg)), { mcpServers: { other: { x: 1 } } });
    else assert.equal(fs.readFileSync(cfg, 'utf8'), prior);
  });
}
