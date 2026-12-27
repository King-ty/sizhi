#!/usr/bin/env node
// End-to-end verification of packaged local executables (small on-demand package + full offline package).
// Tests run in clean env (PATH=/usr/bin:/bin, no Node), clean temp HOME/cache/cwd, real static HTTP server
// serving ONLY runtime resources (never qa-data / fat manifest / vectors), tamper SHA-256 rejection,
// server shutdown offline cache reuse, full offline --offline, and real binary install -> MCP stdio loop.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ART42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
const PASS_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.example.json');
const REJ_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json');

const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript; charset=utf-8',
};

export function startRuntimeOnlyStaticServer(opts = {}) {
  const publicDir = path.resolve(opts.publicDir || path.join(ROOT, 'public'));
  const requestedPaths = [];
  const tamperWasmFor = opts.tamperWasmFor || '';

  const isRuntimeAllowed = (rel) => {
    if (rel === 'model-data/models-index.json' || rel === 'model-data/resource-hashes.json'
      || rel === 'model-data/corpus-bundle.json' || rel === 'model-data/corpus-registry.json') return true;
    if (rel.startsWith('model-data/spec-packs/') && rel.endsWith('.json')) return true;
    if (rel.startsWith('model-data/corpus-packs/') && rel.endsWith('.json')) return true;
    if (rel === 'wasm/wasm-packs.json') return true;
    if (rel.startsWith('wasm/') && (rel.endsWith('.wasm') || rel.endsWith('.mjs'))) return true;
    return false;
  };

  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
    requestedPaths.push(rel);
    if (!isRuntimeAllowed(rel)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `forbidden non-runtime path: ${rel}` }));
      return;
    }
    const full = path.join(publicDir, rel);
    if (!full.startsWith(publicDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const bytes = fs.readFileSync(full);
    const body = tamperWasmFor && rel === tamperWasmFor ? Buffer.concat([bytes.subarray(0, Math.min(64, bytes.length)), Buffer.from('00')]) : bytes;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(body);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server,
        url: `http://127.0.0.1:${port}/`,
        port,
        requestedPaths,
        async close() {
          await new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections();
            setTimeout(r, 500).unref();
          });
        },
      });
    });
  });
}

async function runBin(bin, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 120_000;
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd || opts.cleanCwd || os.tmpdir(),
      env: opts.env || { PATH: '/usr/bin:/bin', HOME: opts.homeDir || os.tmpdir() },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const outChunks = [];
    const errChunks = [];
    let done = false;
    const finish = (code, signal, errMsg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8') + (errMsg ? `\n${errMsg}` : ''),
        error: errMsg || '',
      });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (e) => finish(null, null, String(e.message || e)));
    child.on('close', (code, signal) => finish(code, signal, ''));
  });
}

function parseJsonOut(r, label) {
  try { return JSON.parse(r.stdout); } catch {
    throw new Error(`${label} 输出非合法 JSON（退出码 ${r.code}）：stdout=${r.stdout.slice(0, 200)} stderr=${r.stderr.slice(0, 300)}`);
  }
}

async function withMcpClient({ command, args, env, cwd }, fn) {
  const transport = new StdioClientTransport({ command, args, env, cwd, stderr: 'pipe' });
  const client = new Client({ name: 'sizhi-verify-exe', version: '1.0.0' });
  await client.connect(transport, { timeout: 60_000 });
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

export async function verifyPackagedExecutables(opts = {}) {
  const summaryPath = opts.packagesSummary || path.join(ROOT, 'release-dist/packages/packages-summary.json');
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const binName = summary.binName || 'sizhi';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-verify-exe-'));
  const report = { checks: {}, timestampsNote: 'all values measured live' };

  try {
    // ---------------- 小首包：二进制拷到完全无 resources/ 的独立干净目录 ----------------
    const smallIsoDir = path.join(tmp, 'small-iso');
    fs.mkdirSync(smallIsoDir, { recursive: true });
    const smallBin = path.join(smallIsoDir, binName);
    fs.copyFileSync(path.join(summary.smallStageDir, binName), smallBin);
    fs.chmodSync(smallBin, 0o755);

    const cleanCwd = path.join(tmp, 'clean-cwd');
    const homeDir = path.join(tmp, 'clean-home');
    fs.mkdirSync(cleanCwd, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    assertNoLocalPublicOrResources(cleanCwd, smallIsoDir);

    const baseEnv = { PATH: '/usr/bin:/bin', HOME: homeDir, NO_COLOR: '1' };
    const cacheDir = path.join(tmp, 'http-cache');

    const v = await runBin(smallBin, ['--version'], { env: baseEnv, cwd: cleanCwd });
    report.checks.version = { code: v.code, stdout: v.stdout.trim() };
    assertTrue(v.code === 0 && v.stdout.trim() === PKG.version, `--version 失败：${JSON.stringify(report.checks.version)}`);

    // 静态源仅含运行时资源
    const httpSrv = await startRuntimeOnlyStaticServer();
    try {
      const commonArgs = ['--base-url', httpSrv.url, '--cache-dir', cacheDir];
      const pRun = await runBin(smallBin, ['selfcheck', PASS_EX, '--compact', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      const passJ = parseJsonOut(pRun, '小首包在线按需 selfcheck pass');
      report.checks.smallOnlinePass = { code: pRun.code, overall: passJ.overall };
      assertTrue(pRun.code === 0 && passJ.overall === 'pass', `在线 selfcheck 未 pass：${pRun.stderr.slice(0, 300)}`);

      const rRun = await runBin(smallBin, ['selfcheck', REJ_EX, '--compact', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      const rejJ = parseJsonOut(rRun, '小首包在线按需 selfcheck reject');
      report.checks.smallOnlineReject = { code: rRun.code, overall: rejJ.overall };
      assertTrue(rRun.code === 1 && rejJ.overall === 'rejected', `在线 reject 退出码/结论异常：code=${rRun.code}`);

      const listJ = parseJsonOut(await runBin(smallBin, ['list', 'art42GeneralTimeLimit', ...commonArgs], { env: baseEnv, cwd: cleanCwd }), 'list');
      assertTrue(Array.isArray(listJ) && listJ.some((m) => m.id === ART42), '小首包 list 查询未找到 art42 模型');

      const specJ = parseJsonOut(await runBin(smallBin, ['spec', ART42, ...commonArgs], { env: baseEnv, cwd: cleanCwd }), 'spec');
      assertTrue(Array.isArray(specJ.params) && Array.isArray(specJ.assumptions) && Array.isArray(specJ.externalFactsArr), '小首包 spec 返回参数与完整说明数组');

      const allWasmTotal = (fs.readdirSync(path.join(ROOT, 'public/wasm')).filter((f) => f.endsWith('.wasm'))).length;
      const cachedWasm = [];
      const walkCache = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walkCache(p);
        else if (e.name.endsWith('.wasm')) cachedWasm.push(p);
      });
      walkCache(cacheDir);
      report.checks.onDemandCache = { cachedWasmCount: cachedWasm.length, totalWasmPacks: allWasmTotal, wasmHttpRequests: httpSrv.requestedPaths.filter((p) => p.endsWith('.wasm')).length };
      assertTrue(cachedWasm.length >= 1 && cachedWasm.length < allWasmTotal, `首包缓存应只按需缓存部分 WASM（实缓存 ${cachedWasm.length}/${allWasmTotal}）`);
      assertTrue(httpSrv.requestedPaths.some((p) => p.endsWith('.wasm')), '在线拉取未发生任何 .wasm HTTP 请求');
      assertTrue(!httpSrv.requestedPaths.some((p) => /precompute-|manifest\.json|catalog\.json|verification-vectors/.test(p)), '客户端请求了胖清单/预计算/向量文件');

      // SHA-256 篡改拒绝验证（独立干净缓存目录，服务器篡改某个被请求的 .wasm 字节）
      const targetWasm = httpSrv.requestedPaths.find((p) => p.endsWith('.wasm')) || 'wasm/bridge_models.wasm';
      const tamperSrv = await startRuntimeOnlyStaticServer({ tamperWasmFor: targetWasm });
      try {
        const tamperCache = path.join(tmp, 'tamper-cache');
        const tamperedRun = await runBin(smallBin, ['run', ART42, '[35,"negated"]', '--base-url', tamperSrv.url, '--cache-dir', tamperCache], { env: baseEnv, cwd: cleanCwd });
        const combined = `${tamperedRun.stdout}\n${tamperedRun.stderr}`;
        report.checks.sha256TamperRejected = { exitCode: tamperedRun.code, mentionsSha256: combined.includes('SHA-256') };
        assertTrue(tamperedRun.code !== 0 && combined.includes('SHA-256'), `篡改 .wasm 未被 SHA-256 fail-closed 拦截：${combined.slice(0, 300)}`);
      } finally {
        await tamperSrv.close();
      }
    } finally {
      await httpSrv.close();
    }

    // 服务器已关闭，用 --offline 从缓存复跑（含 stdio MCP 官方客户端在离线缓存环境握手）
    assertTrue(!httpSrv.server.listening, 'HTTP 源必须已关闭后再做 --offline 离线复跑');
    const offRun = await runBin(smallBin, ['selfcheck', PASS_EX, '--compact', '--offline', '--cache-dir', cacheDir], { env: baseEnv, cwd: cleanCwd });
    const offPass = parseJsonOut(offRun, '离线缓存复跑 selfcheck');
    report.checks.smallOfflineCacheRerun = { code: offRun.code, overall: offPass.overall, serverListening: httpSrv.server.listening };
    assertTrue(offRun.code === 0 && offPass.overall === 'pass', `--offline 离线缓存复跑失败：${offRun.stderr.slice(0, 300)}`);

    await withMcpClient({
      command: smallBin,
      args: ['mcp'],
      env: { PATH: '/usr/bin:/bin', HOME: homeDir, SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: cacheDir, SIZHI_BASE_URL: 'http://127.0.0.1:1/' },
      cwd: cleanCwd,
    }, async (client) => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      assertTrue(toolNames.length === 4 && toolNames.includes('legal_selfcheck'), `stdio MCP 工具数异常：${toolNames.join(',')}`);
      const pr = await client.callTool({ name: 'legal_selfcheck', arguments: { request: JSON.parse(fs.readFileSync(PASS_EX, 'utf8')) } });
      assertTrue(pr.isError !== true && JSON.parse(pr.content[0].text).overall === 'pass', 'MCP stdio legal_selfcheck pass 失败');
      report.checks.mcpStdioOfflineCache = { ok: true, toolCount: tools.tools.length };
    });

    // 真实二进制 install -> 用写出的 MCP 配置拉起 stdio 官方客户端 -> uninstall 还原
    const cfgDir = path.join(tmp, 'fake-agent-cfg');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'mcp.json');
    const skillDir = path.join(cfgDir, 'skills');
    const origCfg = { mcpServers: { other: { command: '/usr/bin/true', args: [] } } };
    fs.writeFileSync(cfgPath, JSON.stringify(origCfg, null, 2) + '\n');
    const inst = await runBin(smallBin, ['install', '--config', cfgPath, '--skill-dir', skillDir, '--executable', smallBin, '--agent', 'auto'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(inst.code === 0, `二进制 install 失败：${inst.stderr}`);
    const writtenCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assertTrue(writtenCfg.mcpServers.sizhi.command === smallBin && path.isAbsolute(writtenCfg.mcpServers.sizhi.command), 'install 写入 command 非可执行绝对路径');
    assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')), 'install 未写入 SKILL.md');

    await withMcpClient({
      command: writtenCfg.mcpServers.sizhi.command,
      args: writtenCfg.mcpServers.sizhi.args,
      env: { PATH: '/usr/bin:/bin', HOME: homeDir, SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: cacheDir },
      cwd: cleanCwd,
    }, async (client) => {
      const runRes = await client.callTool({ name: 'legal_run_model', arguments: { modelId: ART42, args: [15, 'negated'] } });
      const parsed = JSON.parse(runRes.content[0].text);
      assertTrue(parsed.run && parsed.run.status === 'ok', '通过 install 配置拉起的 MCP 模型真算失败');
    });

    const uninst = await runBin(smallBin, ['uninstall', '--config', cfgPath, '--skill-dir', skillDir], { env: baseEnv, cwd: cleanCwd });
    assertTrue(uninst.code === 0 && JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.sizhi === undefined, '二进制 uninstall 未移除条目');
    assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')) === false, '二进制 uninstall 未清理 SKILL.md');
    report.checks.realBinaryInstallMcpUninstall = { ok: true, preservedOther: Boolean(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.other) };
    assertTrue(report.checks.realBinaryInstallMcpUninstall.preservedOther, 'uninstall 误删其他 MCP 条目');

    // ---------------- 全量离线包：拷贝完整目录到隔离位置，同级 resources/ 直接离线 ----------------
    const offlineIsoParent = path.join(tmp, 'offline-iso');
    fs.mkdirSync(offlineIsoParent, { recursive: true });
    const offlineCopy = path.join(offlineIsoParent, 'offline-bundle');
    fs.cpSync(summary.offlineStageDir, offlineCopy, { recursive: true });
    const offBin = path.join(offlineCopy, binName);
    const offPackEnv = { PATH: '/usr/bin:/bin', HOME: homeDir, NO_COLOR: '1' };

    const ofPassRun = await runBin(offBin, ['selfcheck', PASS_EX, '--compact', '--offline'], { env: offPackEnv, cwd: cleanCwd });
    const ofPass = parseJsonOut(ofPassRun, '全量离线包 --offline selfcheck');
    const qvOk = ofPass.checks?.find((c) => c.code === 'quote-verbatim')?.ok === true;
    report.checks.fullOfflinePass = { code: ofPassRun.code, overall: ofPass.overall, quoteVerbatimOk: qvOk };
    assertTrue(ofPassRun.code === 0 && ofPass.overall === 'pass' && qvOk, `全量离线包 --offline 自证/法条核验未通过：${ofPassRun.stderr.slice(0, 200)}`);

    // 全量离线包 serve 冒烟：随机端口启动，无 token 401，带 token /api/run 正常
    const freePort = await getFreePort();
    const child = spawn(offBin, ['serve', '--port', String(freePort), '--dist-dir', path.join(ROOT, 'dist-web')], {
      cwd: offlineCopy,
      env: offPackEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serveStderr = '';
    child.stderr.on('data', (c) => { serveStderr += c.toString(); });
    try {
      let token = '';
      for (let i = 0; i < 60; i += 1) {
        const m = serveStderr.match(/token=([0-9a-f]+)/);
        if (m) { token = m[1]; break; }
        await new Promise((r) => setTimeout(r, 200));
      }
      assertTrue(Boolean(token), `全量离线包 serve 未输出 token：${serveStderr.slice(0, 300)}`);
      const noAuth = await fetch(`http://127.0.0.1:${freePort}/api/models`);
      assertTrue(noAuth.status === 401, `全量离线包 serve 无 token 未返回 401：${noAuth.status}`);
      const withAuth = await fetch(`http://127.0.0.1:${freePort}/api/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: ART42, args: [35, 'negated'] }),
      });
      const j = await withAuth.json();
      assertTrue(withAuth.status === 200 && j.status === 'ok' && j.result === 'established', '全量离线包 serve /api/run 失败');
      report.checks.fullOfflineServe = { ok: true, unauthStatus: noAuth.status, authedRunResult: j.result };
    } finally {
      child.kill('SIGKILL');
      await new Promise((r) => child.on('exit', r));
    }

    report.ok = true;
    report.summaryMeta = { seaBytes: summary.seaBytes, smallTarBytes: summary.smallTarBytes, offlineTarBytes: summary.offlineTarBytes };
    return report;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function assertNoLocalPublicOrResources(...dirs) {
  for (const d of dirs) {
    for (const bad of ['public/model-data', 'resources', 'qa-data']) {
      if (fs.existsSync(path.join(d, bad))) throw new Error(`干净目录断言失败：${d} 不应含 ${bad}`);
    }
  }
}

function assertTrue(cond, msg) {
  if (!cond) throw new Error(msg);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyPackagedExecutables()
    .then((rep) => {
      fs.mkdirSync(path.join(ROOT, 'release-dist'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'release-dist/exe-verification-report.json'), JSON.stringify(rep, null, 2), 'utf8');
      console.log('[verify:exe] 全部通过：\n' + JSON.stringify(rep.checks, null, 2));
    })
    .catch((e) => {
      console.error(`[verify:exe] 失败：${e?.stack || e?.message || e}`);
      process.exit(1);
    });
}
