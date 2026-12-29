import test from 'node:test';
import { isBuiltin } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function walkTs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(p));
    else if (e.isFile() && (/\.[cm]?[jt]sx?$/.test(e.name))) out.push(p);
  }
  return out;
}

function importsOf(src) {
  const specs = [];
  for (const m of src.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) specs.push(m[1]);
  for (const m of src.matchAll(/import\s*\(\s*['"]([^'"]+)['"]/g)) specs.push(m[1]);
  return specs;
}

test('架构红线：lib/ 纯函数层零 node:*/web/adapters 依赖与 DOM 全局依赖', () => {
  for (const f of walkTs(path.join(ROOT, 'lib'))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const spec of importsOf(src)) {
      assert.equal(spec.startsWith('node:'), false, `${path.relative(ROOT, f)} 不得 import ${spec}`);
      assert.equal(spec.includes('web/'), false, `${path.relative(ROOT, f)} 不得依赖 web 层：${spec}`);
      assert.equal(spec.includes('adapters/'), false, `${path.relative(ROOT, f)} 不得反向依赖适配层：${spec}`);
    }
    assert.equal(/\bwindow\s*\./.test(src) || /\bdocument\s*\./.test(src), false, `${path.relative(ROOT, f)} 不得访问浏览器 window/document`);
  }
});

test('架构红线：共享 adapters（非 node-* 文件）不得 import node: 内置模块或 web/ 或 cli/', () => {
  for (const f of walkTs(path.join(ROOT, 'adapters'))) {
    const base = path.basename(f);
    if (base.startsWith('node-')) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const spec of importsOf(src)) {
      assert.equal(spec.startsWith('node:'), false, `${path.relative(ROOT, f)} 共享适配器不得 import ${spec}（Node 专属请放 adapters/node-*）`);
      assert.equal(spec.includes('web/') || spec.includes('cli/'), false, `${path.relative(ROOT, f)} 不得依赖宿主目录：${spec}`);
    }
  }
});

test('MCP SDK 和 zod 只进入 CLI 宿主', () => {
  for (const dir of ['adapters', 'lib', 'web', 'client']) {
    for (const file of walkTs(path.join(ROOT, dir))) {
      for (const spec of importsOf(fs.readFileSync(file, 'utf8'))) {
        assert.doesNotMatch(spec, /^(?:zod|@modelcontextprotocol\/sdk)(?:\/|$)/, path.relative(ROOT, file));
      }
    }
  }
});

test('浏览器源码及动态导入不依赖 Node 宿主', () => {
  for (const file of walkTs(path.join(ROOT, 'web'))) {
    for (const spec of importsOf(fs.readFileSync(file, 'utf8'))) {
      assert.equal(isBuiltin(spec) || /(?:^|\/)(?:cli\/|scripts\/|adapters\/node-)/.test(spec), false,
        `${path.relative(ROOT, file)} 不得导入 ${spec}`);
    }
  }
});

test('架构红线：CLI 与 Web 默认自证/试算统一走共享 WasmModelBridge，不依赖 StaticRunner/summary.json/catalog.json', () => {
  const nodeRt = fs.readFileSync(path.join(ROOT, 'cli/node-runtime.ts'), 'utf8');
  assert.ok(nodeRt.includes('WasmModelBridge'), 'node-runtime 必须使用共享 WasmModelBridge');
  assert.equal(/getNodeBridge\('precompute'/.test(fs.readFileSync(path.join(ROOT, 'cli/mcp-server.ts'), 'utf8')), false, 'MCP 工具不得使用 precompute 取参数 spec');

  const appSrc = fs.readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('StaticRunner'), false, 'Web App 不得默认挂载 StaticRunner 预计算桥');
  assert.equal(appSrc.includes('summary.json'), false, 'Web App 不得读取 summary.json');
  assert.equal(appSrc.includes('catalog.json'), false, 'Web App 不得读取 catalog.json');

  const mcpSrc = fs.readFileSync(path.join(ROOT, 'cli/mcp-server.ts'), 'utf8');
  assert.equal(mcpSrc.includes('factHint'), false, 'MCP 描述中不得残留 factHint');
});
