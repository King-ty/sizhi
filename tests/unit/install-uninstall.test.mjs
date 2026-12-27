import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAgentIntegration, uninstallAgentIntegration } from '../../cli/install.mjs';

function setupTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-install-test-'));
  const fakeExe = path.join(dir, 'bin', 'sizhi');
  fs.mkdirSync(path.dirname(fakeExe), { recursive: true });
  fs.writeFileSync(fakeExe, '#!/bin/sh\necho fake-sizhi\n', 'utf8');
  fs.chmodSync(fakeExe, 0o755);
  return { dir, fakeExe, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('install/uninstall：自动备份、保留他人 MCP 条目、幂等、卸载逐字还原、command 为绝对路径', () => {
  const { dir, fakeExe, cleanup } = setupTemp();
  try {
    const configPath = path.join(dir, 'cfg', 'mcp.json');
    const skillDir = path.join(dir, 'skills');
    const originalObj = { mcpServers: { otherTool: { command: '/usr/bin/other', args: ['x'] } }, theme: 'dark' };
    const originalRaw = JSON.stringify(originalObj, null, 2) + '\n';
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, originalRaw);

    const r1 = installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
    assert.equal(r1.ok, true);
    const after1 = fs.readFileSync(configPath, 'utf8');
    const parsed1 = JSON.parse(after1);
    assert.equal(parsed1.mcpServers.sizhi.command, fakeExe);
    assert.ok(path.isAbsolute(parsed1.mcpServers.sizhi.command), 'command 必须为绝对路径');
    assert.deepEqual(parsed1.mcpServers.sizhi.args, ['mcp']);
    assert.deepEqual(parsed1.mcpServers.otherTool, { command: '/usr/bin/other', args: ['x'] });
    assert.equal(parsed1.theme, 'dark');
    assert.equal(fs.readFileSync(`${configPath}.sizhi-bak`, 'utf8'), originalRaw);
    assert.ok(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')));

    // 幂等：第二次运行内容与备份均不变
    installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
    assert.equal(fs.readFileSync(configPath, 'utf8'), after1);
    assert.equal(fs.readFileSync(`${configPath}.sizhi-bak`, 'utf8'), originalRaw);

    // 卸载：精准移除并恢复原始备份字节
    const u = uninstallAgentIntegration({ configPath, skillDir });
    assert.equal(u.ok, true);
    assert.equal(fs.readFileSync(configPath, 'utf8'), originalRaw, '无其他改动时卸载还原原始文件字节');
    assert.equal(fs.existsSync(`${configPath}.sizhi-bak`), false);
    assert.equal(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')), false);
  } finally {
    cleanup();
  }
});

test('install/uninstall：文件原本不存在时卸载删除新建文件；安装后用户新增配置不被卸载误删；非法 JSON 拒绝写入', () => {
  const { dir, fakeExe, cleanup } = setupTemp();
  try {
    const configPath = path.join(dir, 'new.json');
    const skillDir = path.join(dir, 'sk');
    installAgentIntegration({ configPath, skillDir, executablePath: fakeExe });
    assert.ok(fs.existsSync(configPath));

    // 用户在安装后自行添加其他 MCP 条目
    const edited = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    edited.mcpServers.userAddedLater = { command: '/bin/echo', args: [] };
    fs.writeFileSync(configPath, JSON.stringify(edited, null, 2));

    uninstallAgentIntegration({ configPath, skillDir });
    assert.ok(fs.existsSync(configPath), '用户有新改动时不删除整个配置文件');
    const cleaned = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(cleaned.mcpServers.sizhi, undefined);
    assert.deepEqual(cleaned.mcpServers.userAddedLater, { command: '/bin/echo', args: [] });

    // 全新由 install 创建且之后无其他改动 -> 卸载删除文件
    const cfg2 = path.join(dir, 'created-only.json');
    installAgentIntegration({ configPath: cfg2, skillDir: path.join(dir, 'sk2'), executablePath: fakeExe });
    uninstallAgentIntegration({ configPath: cfg2, skillDir: path.join(dir, 'sk2') });
    assert.equal(fs.existsSync(cfg2), false);

    // 非法 JSON 拒绝写入
    const badPath = path.join(dir, 'bad.json');
    fs.writeFileSync(badPath, '{ invalid json', 'utf8');
    assert.throws(() => installAgentIntegration({ configPath: badPath, skillDir: path.join(dir, 'sk3'), executablePath: fakeExe }), /非法 JSON/);
    assert.equal(fs.readFileSync(badPath, 'utf8'), '{ invalid json');
  } finally {
    cleanup();
  }
});
