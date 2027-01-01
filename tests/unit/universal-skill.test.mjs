import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInstallCli } from '../../cli/install.mjs';

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-universal-'));
  const home = path.join(dir, 'home'), project = path.join(dir, 'project');
  const old = ['SIZHI_CONFIG_DIR', 'SIZHI_INSTALL_HOME', 'APPDATA', 'XDG_CONFIG_HOME'].map(k => [k, process.env[k]]);
  Object.assign(process.env, { SIZHI_CONFIG_DIR: path.join(dir, 'prefs'), SIZHI_INSTALL_HOME: home,
    APPDATA: path.join(home, 'roaming'), XDG_CONFIG_HOME: path.join(home, '.config') });
  t.after(() => {
    for (const [k, value] of old) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const exe = path.join(dir, 'sizhi');
  const projectArgs = ['--scope', 'project', '--project-dir', project];
  async function cli(args, action = 'install', code = 0) {
    let text = '';
    const rc = await runInstallCli([...args, '--executable', exe, '--yes', '--json'], action, {
      isTTY: false, stdout: { write(s) { text += s; } }, stderr: { write() {} },
    });
    assert.equal(rc, code, text.slice(0, 160));
    return JSON.parse(text);
  }
  return { dir, home, project, projectArgs, cli, exe };
}
const skill = (root, sub = '.agents') => path.join(root, sub, 'skills', 'legal-verifier');
const installed = (root, sub) => fs.existsSync(path.join(skill(root, sub), 'SKILL.md'));

test('新安装默认通用目录，用户与项目互不覆盖，预览零写入，自动升级和卸载可发现', async t => {
  const { project, home, cli, projectArgs } = sandbox(t);
  const plan = await cli([...projectArgs, '--dry-run']);
  assert.equal(plan.skillDir, skill(project));
  assert.equal(fs.existsSync(project), false);
  const user = await cli(['--scope', 'user']);
  assert.equal(user.skillDir, skill(home));
  assert.deepEqual(fs.readdirSync(home), ['.agents']);
  const local = await cli(projectArgs);
  assert.equal(local.skillDir, skill(project));
  assert.equal(local.managesMcp, false);
  assert.equal(plan.configPath, null);
  assert.equal(local.configPath, null);
  assert.equal(fs.readdirSync(path.join(local.skillDir, 'examples')).length, 3);
  assert.equal((await cli(projectArgs)).changed, false);
  for (const alias of ['universal', 'codex', 'kimi-code', 'kimi']) {
    assert.equal((await cli([...projectArgs, '--agent', alias])).receiptPath, local.receiptPath);
  }
  assert.equal((await cli(projectArgs, 'uninstall')).removedFiles.length, 4);
  assert.equal(installed(project), false);
  assert.equal(fs.existsSync(local.receiptPath), false);
  assert.ok(installed(home));
  assert.equal((await cli(['--scope', 'user'], 'uninstall')).removedFiles.length, 4);
});

test('只有外部 MCP 文件时默认通用，不解析或重写其他客户端配置', async t => {
  const { project, cli, projectArgs } = sandbox(t);
  const cfg = path.join(project, '.cursor', 'mcp.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '{');
  await cli(projectArgs);
  assert.ok(installed(project));
  assert.equal(installed(project, '.cursor'), false);
  assert.equal(fs.readFileSync(cfg, 'utf8'), '{');
});

test('已有专用安装按原位置升级，不额外创建通用副本', async t => {
  const { project, cli, projectArgs } = sandbox(t);
  for (const agent of ['cursor', 'claude', 'vscode']) {
    const a = await cli([...projectArgs, '--agent', agent]);
    const b = await cli(projectArgs);
    assert.equal(a.skillDir, b.skillDir);
    assert.ok(installed(project, '.' + agent));
    assert.equal(fs.existsSync(path.join(project, '.agents')), false);
    await cli(projectArgs, 'uninstall');
    assert.equal(installed(project, '.' + agent), false);
  }
});

test('通用 Skill 与指定的 MCP 独立装卸，两个组件均不被隐式选中', async t => {
  const { cli, project, projectArgs } = sandbox(t);
  const first = await cli(projectArgs);
  await cli([...projectArgs, '--with-mcp'], 'install', 1);
  const mcp = await cli([...projectArgs, '--agent', 'cursor', '--no-skill']);
  assert.ok(fs.existsSync(mcp.configPath));
  assert.equal(installed(project, '.cursor'), false);
  await cli(projectArgs, 'uninstall', 1);
  await cli([...projectArgs, '--agent', 'cursor', '--no-skill'], 'uninstall');
  assert.equal(fs.existsSync(mcp.configPath), false);
  assert.ok(installed(project));
  assert.ok(fs.existsSync(first.receiptPath));
  await cli([...projectArgs, '--agent', 'universal'], 'uninstall');
  assert.equal(installed(project), false);
});

test('交互首装按范围、选装、客户端、保存、确认分步进行，保留通用 Skill 目录', async t => {
  const { project, home, exe } = sandbox(t);
  const answers = ['2', 'y', '2', 'n', 'y'], questions = [];
  let output = '';
  const rc = await runInstallCli(['--project-dir', project, '--executable', exe], 'install', {
    isTTY: true, stdout: { write(text) { output += text; } }, stderr: { write() {} },
    ask(q) { questions.push(q); return answers.shift(); },
  });
  assert.equal(rc, 0);
  assert.equal(questions.length, 5);
  assert.match(output, /Cursor/);
  assert.match(questions[3], /允许本机保存吗/);
  assert.ok(installed(project));
  assert.equal(installed(project, '.cursor'), false);
  assert.ok(fs.existsSync(path.join(project, '.cursor', 'mcp.json')));
  assert.equal(fs.existsSync(home), false);
});

test('定制目录需传原路径，不按记录跳转或额外创建通用目录', async t => {
  const { dir, project, cli, projectArgs } = sandbox(t);
  const custom = path.join(dir, 'custom skills');
  const args = [...projectArgs, '--skill-dir', custom];
  const saved = await cli([...args, '--agent', 'cursor']);
  assert.equal(saved.skillDir, path.join(custom, 'legal-verifier'));
  await cli(projectArgs, 'install', 2);
  await cli(projectArgs, 'uninstall', 2);
  assert.equal(fs.existsSync(path.join(project, '.agents')), false);
  assert.equal((await cli(args)).changed, false);
  assert.equal((await cli(args, 'uninstall')).removedFiles.length, 4);
});

test('通用安装选择 MCP 时可取消，别名不冒充客户端，安装前不授权保存', async t => {
  const { dir, cli, project, projectArgs, exe } = sandbox(t);
  for (const agent of ['codex', 'kimi-code', 'kimi']) {
    await cli([...projectArgs, '--agent', agent, '--with-mcp'], 'install', 2);
  }
  const answers = ['y', ''];
  const result = await runInstallCli([...projectArgs, '--executable', exe], 'install', {
    isTTY: true, stdout: { write() {} }, stderr: { write() {} }, ask: () => answers.shift(),
  });
  assert.equal(result, 1);
  assert.equal(answers.length, 0);
  assert.equal(fs.existsSync(project), false);
  assert.equal(fs.existsSync(path.join(dir, 'prefs')), false);
});

test('多目标对话只列一次，只装了 Skill 的选项显示实际目录', async t => {
  const { projectArgs, cli, exe } = sandbox(t);
  const a = await cli([...projectArgs, '--agent', 'cursor']);
  const b = await cli([...projectArgs, '--agent', 'vscode']);
  let output = '';
  const stream = { write(s) { output += s; } };
  assert.equal(await runInstallCli([...projectArgs, '--executable', exe], 'uninstall',
    { isTTY: true, stdout: stream, stderr: stream, ask: () => '' }), 1);
  for (const item of [a, b]) {
    assert.equal(output.split(item.skillDir).length, 2);
    assert.equal(output.includes(item.configPath), false);
    assert.ok(fs.existsSync(item.receiptPath));
  }
});

test('交互只升级选中的 Claude MCP，不碰另列的共享 Skill 和用户改动', async t => {
  const { projectArgs, cli, exe } = sandbox(t);
  const first = await cli([...projectArgs, '--agent', 'claude-code', '--with-mcp']);
  const before = fs.readFileSync(first.skillReceiptPath);
  const edited = path.join(first.skillDir, 'SKILL.md');
  fs.appendFileSync(edited, '\nlocal change');
  const newExe = exe + '-updated', answers = ['2', 'y'];
  const rc = await runInstallCli([...projectArgs, '--executable', newExe], 'install',
    { isTTY: true, stdout: { write() {} }, stderr: { write() {} }, ask: () => answers.shift() });
  assert.equal(rc, 0);
  assert.equal(answers.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(first.configPath)).mcpServers.sizhi.command, newExe);
  assert.ok(fs.readFileSync(edited, 'utf8').endsWith('local change'));
  assert.deepEqual(fs.readFileSync(first.skillReceiptPath), before);
});

test('从仅 MCP 的记录卸载，不会因 force 清理同目录未安装的 Skill', async t => {
  const { projectArgs, cli, project } = sandbox(t);
  const target = await cli([...projectArgs, '--agent', 'cursor', '--no-skill']);
  const pathToKeep = path.join(skill(project, '.cursor'), 'SKILL.md');
  fs.mkdirSync(path.dirname(pathToKeep), { recursive: true });
  fs.writeFileSync(pathToKeep, 'manual');
  const result = await cli([...projectArgs, '--force'], 'uninstall');
  assert.equal(result.removedEntry, true);
  assert.equal(result.removedFiles.length, 0);
  assert.equal(fs.existsSync(target.configPath), false);
  assert.equal(fs.readFileSync(pathToKeep, 'utf8'), 'manual');
});
