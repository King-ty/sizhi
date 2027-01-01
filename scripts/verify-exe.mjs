#!/usr/bin/env node
// End-to-end verification of packaged local executables (small on-demand package + full offline package).
// Tests run in clean env (PATH=/usr/bin:/bin, no Node), clean temp HOME/cache/cwd, real static HTTP server
// serving ONLY runtime resources (never qa-data / fat manifest / vectors), tamper SHA-256 rejection,
// server shutdown offline cache reuse, full offline --offline, and real binary install -> MCP stdio loop.

import fs from 'node:fs';
import { proofFixture } from '../tests/proof-fixture.mjs';
import { getNodeWasmBridge } from '../cli/node-runtime.mjs';
import { localInventory, checkResources } from '../adapters/node-resource-inventory.ts';
import { deliveryDiagnostic, extractDelivery, targets } from './delivery.ts';
import { once } from 'node:events';
import { readyService, stopService, verifyInstall } from './verify-runtime.mjs';
import { parseModelsIndex } from '../lib/bridge/model-index.ts';
import { inventoryPath, extensions } from '../lib/resources/manifest.ts';
import { currentRelease } from './runtime-hashes.mjs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ART42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
const PASS_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.example.json');
const REJ_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json');

/** @type {Record<string, string>} */
const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript; charset=utf-8',
  '.gz': 'application/gzip',
  '.bin': 'application/octet-stream',
};
const GAPS_SEED_MODEL = 'CnLaw.Semantics.FirstHireDoubleWage.firstHireRule';

/**
 * @param {{publicDir?:string, tamperWasmFor?:string}} [opts]
 * @returns {Promise<{server: http.Server, url:string, port:number, requestedPaths:string[], close():Promise<void>}>}
 */
export function startRuntimeOnlyStaticServer(opts = {}) {
  const publicDir = path.resolve(opts.publicDir || path.join(ROOT, 'public'));
  /** @type {string[]} */
  const requestedPaths = [];
  const tamperWasmFor = opts.tamperWasmFor || '';

  const inventory = localInventory(publicDir, currentRelease);
  /** @param {string} rel */
  const isRuntimeAllowed = (rel) => rel === inventoryPath || Object.hasOwn(inventory.files, rel);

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
      const address = server.address();
      assertTrue(address && typeof address !== 'string', '未获得 HTTP 服务地址');
      const port = address.port;
      resolve({
        server,
        url: `http://127.0.0.1:${port}/`,
        port,
        requestedPaths,
        async close() {
          await new Promise((r) => {
            server.close(() => r(undefined));
            server.closeAllConnections();
            setTimeout(r, 500).unref();
          });
        },
      });
    });
  });
}

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {import('./package-types.ts').CommandOptions} [opts]
 * @returns {Promise<import('./package-types.ts').CommandResult>}
 */
async function runBin(bin, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 120_000;
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd || opts.cleanCwd || os.tmpdir(),
      env: opts.env || cleanEnv(opts.homeDir || os.tmpdir(), opts.tmpDir),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    /** @type {Buffer[]} */
    const outChunks = [];
    /** @type {Buffer[]} */
    const errChunks = [];
    let done = false;
    /**
     * @param {number|null} code
     * @param {NodeJS.Signals|null} signal
     * @param {string} errMsg
     */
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

/**
 * @param {string} homeDir
 * @param {string} [tmpDir]
 * @returns {Record<string, string>}
 */
function cleanEnv(homeDir, tmpDir) {
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:/Windows';
    return {
      PATH: path.join(sysRoot, 'System32'),
      HOME: homeDir,
      USERPROFILE: homeDir,
      TEMP: tmpDir || os.tmpdir(),
      TMP: tmpDir || os.tmpdir(),
      SystemRoot: sysRoot,
      WINDIR: sysRoot,
      ComSpec: process.env.ComSpec || path.join(sysRoot, 'System32', 'cmd.exe'),
      PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
      NO_COLOR: '1',
    };
  }
  return { PATH: '/usr/bin:/bin', HOME: homeDir, TMPDIR: tmpDir || os.tmpdir(), NO_COLOR: '1' };
}

/**
 * @param {import('./package-types.ts').CommandResult} r
 * @param {string} label
 */
function parseJsonOut(r, label) {
  if (/未知远程客户端命令/.test(r.stdout) || /未知远程客户端命令/.test(r.stderr)) {
    throw new Error(`${label} 输出混入双入口/远程客户端错误：${(r.stderr || r.stdout).slice(0, 200)}`);
  }
  try { return JSON.parse(r.stdout); } catch {
    throw new Error(`${label} 输出非合法 JSON（退出码 ${r.code}）：stdout=${r.stdout.slice(0, 200)} stderr=${r.stderr.slice(0, 300)}`);
  }
}

/** @param {Awaited<ReturnType<Client['callTool']>>} result */
function parseTool(result) {
  const first = Array.isArray(result.content) && result.content[0];
  if (first?.type !== 'text' || typeof first.text !== 'string') throw new Error('MCP 结果缺少文本内容。');
  return JSON.parse(first.text);
}

/**
 * @template T
 * @param {{ command:string, args:string[], env:Record<string,string>, cwd:string }} options
 * @param {(client: Client) => Promise<T>} fn
 */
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

/** @param {{packagesSummary?:string, profile?:string}} [opts] */
export async function verifyPackagedExecutables(opts = {}) {
  const summaryPath = opts.packagesSummary || path.join(ROOT, 'release-dist/packages/packages-summary.json');
  /** @type {import('./package-types.ts').PackageSummary} */
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const selected = opts.profile;
  const profiles = targets(summary, selected);
  const binName = process.platform === 'win32' ? 'sizhi.exe' : 'sizhi';
  if (summary.binName !== binName || summary.applicationVersion !== currentRelease.applicationVersion
    || summary.upstreamCommit !== currentRelease.upstreamCommit || !summary.archiveHashes) {
    throw new Error('交付物的程序、平台或上游版本不匹配，请重新打包。');
  }
  // Erase both intermediate paths to make any unintended fallback fail.
  summary.smallStageDir = path.join('missing', 'small');
  summary.offlineStageDir = path.join('missing', 'offline');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-verify-exe-'));
  /** @type {import('./package-types.ts').PackageVerification} */
  const report = { checks: {}, timestampsNote: 'all values measured live' };

  const context = { tmp, summary, binName, report };
  try {
    const archives = [];
    for (const profile of profiles) {
      const item = await extractDelivery(summary, profile, tmp, ROOT);
      archives.push(item.check);
      if (profile === 'small') summary.smallStageDir = item.dir;
      if (profile === summary.profile) summary.offlineStageDir = item.dir;
    }
    report.checks.archives = archives;
    if (selected) {
      delete summary.extensions;
      delete summary.sqliteSearchPackTar;
    }
    if (!selected || selected === 'small') await verifySmall(context);
    if (!selected || selected === summary.profile) await verifyOffline(context);
    if (!selected) report.checks.installUpgrade = await verifyInstall(summary);
    report.ok = true;
    report.summaryMeta = { seaBytes: summary.seaBytes, smallTarBytes: summary.smallTarBytes, offlineTarBytes: summary.offlineTarBytes };
    return report;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @param {import('./package-types.ts').CheckContext} context */
async function verifySmall({ tmp, summary, binName, report }) {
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

    const baseEnv = cleanEnv(homeDir, tmp);
    const cacheDir = path.join(tmp, 'http-cache');
    const sqliteInstallDir = path.join(tmp, 'sqlite-installed-dir');
    const sqliteCacheDir = path.join(tmp, 'sqlite-dl-cache');

    const v = await runBin(smallBin, ['--version'], { env: baseEnv, cwd: cleanCwd });
    report.checks.version = { code: v.code, stdout: v.stdout.trim() };
    assertTrue(v.code === 0 && v.stdout.trim() === PKG.version && v.stderr.trim() === '', `--version 失败或 stderr 非空：${JSON.stringify({ code: v.code, stdout: v.stdout.slice(0, 200), stderr: v.stderr.slice(0, 200) })}`);

    // 静态源仅含运行时资源
    const publicDir = path.join(ROOT, 'public');
    const httpSrv = await startRuntimeOnlyStaticServer({ publicDir });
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

      const multi = await runBin(smallBin, ['selfcheck', PASS_EX, REJ_EX, '--compact', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      /** @type {Awaited<ReturnType<typeof import('../adapters/node-batch.ts').runSelfCheckBatch>>} */
      const batch = parseJsonOut(multi, '小首包批量自证');
      assertTrue(multi.code === 1 && batch.exitCode === 1 && batch.results?.length === 2 &&
        JSON.stringify(batch.results.map(x => x.report)) === JSON.stringify([passJ, rejJ]), '批量报告与单份输出不一致');
      report.checks.batch = batch.totals;

      const listJ = parseJsonOut(await runBin(smallBin, ['list', 'art42GeneralTimeLimit', ...commonArgs], { env: baseEnv, cwd: cleanCwd }), 'list');
      assertTrue(Array.isArray(listJ) && listJ.some((m) => m.id === ART42), '小首包 list 查询未找到 art42 模型');

      const specJ = parseJsonOut(await runBin(smallBin, ['spec', ART42, ...commonArgs], { env: baseEnv, cwd: cleanCwd }), 'spec');
      assertTrue(Array.isArray(specJ.params) && Array.isArray(specJ.assumptions) && Array.isArray(specJ.externalFactsArr), '小首包 spec 返回参数与完整说明数组');

      const allWasmTotal = (fs.readdirSync(path.join(ROOT, 'public/wasm')).filter((f) => f.endsWith('.wasm'))).length;
      const cachedWasm = [];
      /**
       * @param {string} d
       * @returns {void}
       */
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

      // --- 小首包全文检索 scan（--json 与人类可读）、图查漏 gaps、SQLite 一键安装闭环（全部隔离临时目录） ---
      const sSearchJ = parseJsonOut(await runBin(smallBin, ['search', '哺乳', '--scope', 'articles', '--json', ...commonArgs], { env: baseEnv, cwd: cleanCwd }), '小首包 search scan --json');
      assertTrue(sSearchJ.engine === 'scan' && Array.isArray(sSearchJ.articleHits) && sSearchJ.articleHits.length > 0, `小首包 scan 搜索未命中：${JSON.stringify(sSearchJ).slice(0, 200)}`);
      const sSearchHuman = await runBin(smallBin, ['search', '哺乳', '--limit', '2', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      assertTrue(sSearchHuman.code === 0 && sSearchHuman.stdout.includes('引擎') && sSearchHuman.stdout.includes('原文精确扫描'), '小首包 search 人类可读输出缺少中文引擎标识');
      // Warm both text packs into cacheDir for later offline stdio MCP search
      const sWarmAll = await runBin(smallBin, ['search', '哺乳', '--scope', 'all', '--limit', '1', '--json', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      assertTrue(sWarmAll.code === 0, `预热 models-text 检索包失败：${sWarmAll.stderr}`);

      const sGaps = parseJsonOut(await runBin(smallBin, ['gaps', '--model', GAPS_SEED_MODEL, '--json', ...commonArgs], { env: baseEnv, cwd: cleanCwd }), '小首包 gaps --json');
      assertTrue(sGaps.strictEnabled === false && sGaps.strictOk === null && typeof sGaps.strictGapCount === 'number', 'gaps 默认非严格返回须 strictEnabled=false 且 strictOk=null');
      const sGapsStrict = await runBin(smallBin, ['gaps', '--model', GAPS_SEED_MODEL, '--strict', '--json', ...commonArgs], { env: baseEnv, cwd: cleanCwd });
      const sGapsStrictJ = parseJsonOut(sGapsStrict, '小首包 gaps --strict --json');
      assertTrue((sGapsStrict.code === 0 || sGapsStrict.code === 1) && sGapsStrictJ.strictEnabled === true && typeof sGapsStrictJ.strictOk === 'boolean', 'gaps --strict 退出码与 strictOk 不对应');
      report.checks.smallSearchAndGaps = { scanArticles: sSearchJ.articleHits.length, gapsTotal: sGaps.totalGaps, strictGapCount: sGaps.strictGapCount, strictExitCode: sGapsStrict.code };

      if (summary.sqliteSearchPackTar) {
        // SQLite one-click install closure
        const uninstSearch = await runBin(smallBin, ['search', '哺乳', '--engine', 'sqlite-fts5', '--install-dir', sqliteInstallDir, '--offline', '--json'], { env: baseEnv, cwd: cleanCwd });
        assertTrue(uninstSearch.code !== 0 && uninstSearch.stdout.includes('search-engine install sqlite'), `未安装 sqlite 引擎却查询应非零并提示安装命令：${uninstSearch.stdout}`);

        const noYesInstall = await runBin(smallBin, ['search-engine', 'install', 'sqlite', '--install-dir', sqliteInstallDir, '--base-url', httpSrv.url, '--cache-dir', sqliteCacheDir], { env: baseEnv, cwd: cleanCwd });
        assertTrue(noYesInstall.code === 1 && !fs.existsSync(sqliteInstallDir), `非交互不带 --yes 安装必须退出码 1 且零写入：code=${noYesInstall.code}`);

        const yesInstall = await runBin(smallBin, ['search-engine', 'install', 'sqlite', '--install-dir', sqliteInstallDir, '--base-url', httpSrv.url, '--cache-dir', sqliteCacheDir, '--yes', '--json'], { env: baseEnv, cwd: cleanCwd });
        assertTrue(yesInstall.code === 0 && JSON.parse(yesInstall.stdout).ok === true, `在线一键安装失败：${yesInstall.stderr}\n${yesInstall.stdout.slice(0, 300)}`);
        const stAfterInst = parseJsonOut(await runBin(smallBin, ['search-engine', 'status', '--install-dir', sqliteInstallDir, '--json'], { env: baseEnv, cwd: cleanCwd }), 'sqlite status after install');
        assertTrue(stAfterInst.sqliteInstalled === true && stAfterInst.sizeBytes > 0, '安装后 status 应显示已安装');

        const rmNoYes = await runBin(smallBin, ['search-engine', 'remove', 'sqlite', '--install-dir', sqliteInstallDir], { env: baseEnv, cwd: cleanCwd });
        assertTrue(rmNoYes.code === 1 && fs.existsSync(path.join(sqliteInstallDir, 'model-data/search-sqlite/sqlite3.wasm')), '非交互 remove 无 --yes 不得删除文件');
        report.checks.sqliteOnlineInstallFlow = { installedBytes: stAfterInst.sizeBytes, noYesExitCode: noYesInstall.code };
      }

      // SHA-256 篡改拒绝验证（独立干净缓存目录，服务器篡改某个被请求的 .wasm 字节）
      const targetWasm = httpSrv.requestedPaths.find((p) => p.endsWith('.wasm')) || 'wasm/bridge_models.wasm';
      const tamperSrv = await startRuntimeOnlyStaticServer({ publicDir, tamperWasmFor: targetWasm });
      try {
        const tamperCache = path.join(tmp, 'tamper-cache');
        const tamperedRun = await runBin(smallBin, ['run', ART42, '[35,"negated"]', '--base-url', tamperSrv.url, '--cache-dir', tamperCache], { env: baseEnv, cwd: cleanCwd });
        const combined = `${tamperedRun.stdout}\n${tamperedRun.stderr}`;
        report.checks.sha256TamperRejected = { exitCode: tamperedRun.code, mentionsSha256: combined.includes('SHA-256') };
        assertTrue(tamperedRun.code !== 0 && combined.includes('SHA-256'), `篡改 .wasm 未被 SHA-256 fail-closed 拦截：${combined.slice(0, 300)}`);
      } finally {
        await tamperSrv.close();
      }
      // 小首包完整目录 serve 开箱测试（不拷成孤立二进制、不传 --dist-dir，cwd 也不在包目录）
      const smallPkgDir = path.join(tmp, 'small-pkg-dir');
      fs.cpSync(summary.smallStageDir, smallPkgDir, { recursive: true });
      const smallPkgBin = path.join(smallPkgDir, binName);
      const smallServeCache = path.join(tmp, 'small-serve-cache');
      const spChild = spawn(smallPkgBin, ['serve', '--port', '0', '--base-url', httpSrv.url, '--cache-dir', smallServeCache], {
        cwd: cleanCwd,
        env: baseEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let spErr = '';
      let spOut = '';
      spChild.stderr.on('data', (c) => { spErr += c.toString(); });
      spChild.stdout.on('data', (c) => { spOut += c.toString(); });
      try {
        const { address: sBase, token: spToken } = await readyService(spChild, 20_000);
        assertTrue(!spErr.includes('未知远程客户端命令') && !spOut.includes('未知远程客户端命令'), 'serve 混入了双入口错误');
        const htmlR = await fetch(sBase + '/');
        const htmlTxt = await htmlR.text();
        assertTrue(htmlR.status === 200 && htmlTxt.includes('<script'), `小首包 serve 首页未返回打包网页：${htmlR.status}`);
        const srcMatch = htmlTxt.match(/src="([^"]+\.js)"/);
        assertTrue(srcMatch, '首页缺少打包 JS 引用');
        const assetUrl = new URL(srcMatch[1], sBase + '/').href;
        const jsR = await fetch(assetUrl);
        assertTrue(jsR.status === 200 && (jsR.headers.get('content-type') || '').includes('javascript'), '打包 web-ui JS 资源不可访问');
        const idxR = await fetch(sBase + '/model-data/models-index.json');
        const idxJ = parseModelsIndex(await idxR.json());
        assertTrue(idxR.status === 200 && idxJ.models.length === summary.stats.models && idxJ.models.some(m => m.id === ART42 && m.conclusion), 'serve 网页模型索引 /model-data/models-index.json 不可用');
        const api401 = await fetch(sBase + '/api/models');
        const api200 = await fetch(sBase + '/api/models?query=art42GeneralTimeLimit', { headers: { Authorization: `Bearer ${spToken}` } });
        assertTrue(api401.status === 401 && api200.status === 200, '小首包 serve /api/models 鉴权异常');
        const modelPage = await (await fetch(sBase + '/api/models', { headers: { Authorization: `Bearer ${spToken}` } })).json();
        assertTrue(modelPage.total === idxJ.models.length && modelPage.returned === modelPage.models.length
          && modelPage.returned <= 50 && modelPage.nextOffset === modelPage.returned && modelPage.hasMore,
        '小首包本地目录的默认分页无效');
        const spSearch401 = await fetch(sBase + '/api/search?q=' + encodeURIComponent('哺乳'));
        const spSearch200 = await fetch(sBase + '/api/search?q=' + encodeURIComponent('哺乳') + '&scope=articles', { headers: { Authorization: `Bearer ${spToken}` } });
        const spSearchJ = await spSearch200.json();
        assertTrue(spSearch401.status === 401 && spSearch200.status === 200 && spSearchJ.engine === 'scan' && spSearchJ.articleHits.length > 0, '小首包 serve /api/search 鉴权或检索异常');
        const spGapsR = await fetch(sBase + '/api/gaps', { method: 'POST', headers: { Authorization: `Bearer ${spToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ modelIds: [GAPS_SEED_MODEL] }) });
        const spGapsJ = await spGapsR.json();
        assertTrue(spGapsR.status === 200 && spGapsJ.strictOk === null, '小首包 serve /api/gaps 返回异常');
        assertTrue(!httpSrv.requestedPaths.some((p) => /precompute-|manifest\.json|catalog\.json|verification-vectors/.test(p)), 'serve 请求了胖清单/QA 资源');
        report.checks.smallPackageServeOutOfBox = { ok: true, unauthApiStatus: api401.status, authedApiStatus: api200.status, modelIndexCount: idxJ.models.length, modelPageCount: modelPage.returned };
      } finally {
        await stopService(spChild, 'SIGKILL');
      }
    } finally {
      await httpSrv.close();
    }

    // 服务器已关闭，用 --offline 从缓存复跑（含 stdio MCP 官方客户端在离线缓存环境握手）
    // The target source remains the original server, now shut down.
    baseEnv.SIZHI_BASE_URL = httpSrv.url;
    assertTrue(!httpSrv.server.listening, 'HTTP 源必须已关闭后再做 --offline 离线复跑');
    const offScanSearch = parseJsonOut(await runBin(smallBin, ['search', '哺乳', '--offline', '--cache-dir', cacheDir, '--json'], { env: baseEnv, cwd: cleanCwd }), '离线缓存 scan search');
    assertTrue(offScanSearch.engine === 'scan' && offScanSearch.articleHits.length > 0, 'HTTP 源关闭后 --offline 缓存 scan 搜索仍应命中');
    if (summary.sqliteSearchPackTar) {
      const offSqliteSearch = parseJsonOut(await runBin(smallBin, ['search', '哺乳', '--engine', 'sqlite-fts5', '--install-dir', sqliteInstallDir, '--offline', '--json'], { env: baseEnv, cwd: cleanCwd }), '已安装 sqlite --offline 搜索');
      assertTrue(offSqliteSearch.engine === 'sqlite-fts5' && (offSqliteSearch.articleHits.length + offSqliteSearch.modelHits.length) > 0, '安装后断网 --offline sqlite-fts5 搜索必须命中');

      // Offline one-click tarball import (--from-file) + remove closure
      const sqliteTarPath = path.resolve(ROOT, summary.sqliteSearchPackTar);
      assertTrue(fs.existsSync(sqliteTarPath), `缺少本地打包产出的 SQLite 离线一键导入包：${sqliteTarPath}（请先 npm run package:local）`);
      const tarInstallDir = path.join(tmp, 'sqlite-tar-installed');
      const tarInstall = await runBin(smallBin, ['search-engine', 'install', 'sqlite', '--from-file', sqliteTarPath, '--install-dir', tarInstallDir, '--yes', '--json'], { env: baseEnv, cwd: cleanCwd });
      assertTrue(tarInstall.code === 0 && JSON.parse(tarInstall.stdout).ok === true, `--from-file 离线包一键导入失败：${tarInstall.stdout} ${tarInstall.stderr}`);
      const tarSearch = parseJsonOut(await runBin(smallBin, ['search', '行政处罚', '--engine', 'sqlite-fts5', '--install-dir', tarInstallDir, '--offline', '--json'], { env: baseEnv, cwd: cleanCwd }), '离线导入包 --offline 搜索');
      assertTrue(tarSearch.engine === 'sqlite-fts5' && (tarSearch.articleHits.length + tarSearch.modelHits.length) > 0, '离线包导入后 sqlite-fts5 断网搜索须命中');
      const tarRemove = await runBin(smallBin, ['search-engine', 'remove', 'sqlite', '--install-dir', tarInstallDir, '--yes', '--json'], { env: baseEnv, cwd: cleanCwd });
      assertTrue(tarRemove.code === 0, `search-engine remove --yes 失败：${tarRemove.stdout}`);
      const tarStatusAfterRm = parseJsonOut(await runBin(smallBin, ['search-engine', 'status', '--install-dir', tarInstallDir, '--json'], { env: baseEnv, cwd: cleanCwd }), 'remove 后 status');
      assertTrue(tarStatusAfterRm.sqliteInstalled === false, 'remove 后 status 应显示未安装');
      report.checks.sqliteOfflineTarballImportAndRemove = { ok: true, offlineFtsHits: offSqliteSearch.articleHits.length + offSqliteSearch.modelHits.length };
    }

    const offRun = await runBin(smallBin, ['selfcheck', PASS_EX, '--compact', '--offline', '--cache-dir', cacheDir], { env: baseEnv, cwd: cleanCwd });
    const offPass = parseJsonOut(offRun, '离线缓存复跑 selfcheck');
    report.checks.smallOfflineCacheRerun = { code: offRun.code, overall: offPass.overall, serverListening: httpSrv.server.listening };
    assertTrue(offRun.code === 0 && offPass.overall === 'pass', `--offline 离线缓存复跑失败：${offRun.stderr.slice(0, 300)}`);

    const policyDir = path.join(tmp, 'live-mcp-policy');
    const policyEnv = { ...baseEnv, SIZHI_CONFIG_DIR: policyDir };
    await withMcpClient({
      command: smallBin,
      args: ['mcp'],
      env: { ...policyEnv, SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: cacheDir, SIZHI_BASE_URL: httpSrv.url, SIZHI_SEARCH_SQLITE_DIR: sqliteInstallDir },
      cwd: cleanCwd,
    }, async (client) => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      assertTrue(toolNames.length === 8 && toolNames.includes('legal_read_report') && toolNames.includes('legal_selfcheck') && toolNames.includes('legal_search')
        && toolNames.includes('legal_check_gaps') && tools.tools.filter(t => t.annotations?.readOnlyHint).length === 7
        && tools.tools.some(t => t.name === 'legal_request_snapshot' && t.annotations?.readOnlyHint === false),
        'stdio MCP 应保留七个只读工具并另设快照请求');
      const pr = await client.callTool({ name: 'legal_selfcheck', arguments: { request: JSON.parse(fs.readFileSync(PASS_EX, 'utf8')) } });
      assertTrue(pr.isError !== true && parseTool(pr).overall === 'pass', 'MCP stdio legal_selfcheck pass 失败');

      const liveDir = path.join(policyDir, 'reports-v1');
      assertTrue(!fs.existsSync(liveDir), '默认 MCP 不应写报告文件');
      for (const setting of ['on', 'off', 'on']) {
        const set = await runBin(smallBin, ['config', 'set', 'save-reports', setting], { env: policyEnv, cwd: cleanCwd });
        assertTrue(set.code === 0, '另一进程切换保存设置失败');
        const latest = parseTool(await client.callTool({ name: 'legal_selfcheck', arguments: {
          request: JSON.parse(fs.readFileSync(PASS_EX, 'utf8')), proveDependence: false,
        } }));
        assertTrue(latest.overall === 'pass' && /^[a-f0-9]{32}$/.test(latest.reportId), '已连接的 MCP 应返回摘要');
        assertTrue(fs.existsSync(path.join(liveDir, latest.reportId + '.json')) === (setting === 'on'), '已连接的 MCP 未遵守最新保存许可');
      }
      assertTrue(fs.readdirSync(liveDir).length === 2, '重开保存后不得补存');
      report.checks.mcpLiveReportPolicy = { ok: true, saved: 2 };

      const sSearchMcp = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', limit: 3 } });
      assertTrue(sSearchMcp.isError !== true && parseTool(sSearchMcp).articleHits.length > 0, 'MCP stdio 离线缓存 legal_search(scan) 失败');
      if (summary.sqliteSearchPackTar) {
        const sSqliteMcp = await client.callTool({ name: 'legal_search', arguments: { query: '哺乳', engine: 'sqlite-fts5', limit: 3 } });
        assertTrue(sSqliteMcp.isError !== true && parseTool(sSqliteMcp).engine === 'sqlite-fts5', 'MCP stdio 离线 sqlite-fts5 legal_search 失败');
      }
      const gMcp = await client.callTool({ name: 'legal_check_gaps', arguments: { modelIds: [GAPS_SEED_MODEL] } });
      assertTrue(gMcp.isError !== true && parseTool(gMcp).strictOk === null, 'MCP stdio 离线 legal_check_gaps 失败');
      report.checks.mcpStdioOfflineCache = { ok: true, toolCount: tools.tools.length, newToolsVerified: true };
    });

    // 第 75 项：默认只安装 CLI + Skill（不写 MCP 配置），卸载不动原 MCP 配置（全在隔离临时目录）
    const defaultCfgDir = path.join(tmp, 'default-skill-only-cfg');
    fs.mkdirSync(defaultCfgDir, { recursive: true });
    const defaultCfgPath = path.join(defaultCfgDir, 'mcp.json');
    const defaultSkillDir = path.join(defaultCfgDir, 'skills');
    const defaultOrigRaw = JSON.stringify({ mcpServers: { other: { command: '/usr/bin/true', args: [] } } }, null, 2) + '\n';
    fs.writeFileSync(defaultCfgPath, defaultOrigRaw);
    const defaultNoYes = await runBin(smallBin, ['install', '--config', defaultCfgPath, '--skill-dir', defaultSkillDir, '--executable', smallBin, '--agent', 'auto'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(defaultNoYes.code !== 0 && fs.readFileSync(defaultCfgPath, 'utf8') === defaultOrigRaw, '默认 install 非交互缺 --yes 必须拒绝且不写配置');
    const defaultInst = await runBin(smallBin, ['install', '--config', defaultCfgPath, '--skill-dir', defaultSkillDir, '--executable', smallBin, '--agent', 'auto', '--yes'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(defaultInst.code === 0, `默认二进制 install 失败：${defaultInst.stderr}\n${defaultInst.stdout}`);
    assertTrue(fs.readFileSync(defaultCfgPath, 'utf8') === defaultOrigRaw, '默认 install 不得新增或改动已有 MCP 配置');
    assertTrue(fs.existsSync(path.join(defaultSkillDir, 'legal-verifier/SKILL.md')), '默认 install 未写入 SKILL.md');
    const defaultUninst = await runBin(smallBin, ['uninstall', '--config', defaultCfgPath, '--skill-dir', defaultSkillDir, '--yes'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(defaultUninst.code === 0 && fs.readFileSync(defaultCfgPath, 'utf8') === defaultOrigRaw, 'Skill-only uninstall 不得改动已有 MCP 配置');
    report.checks.defaultCliSkillInstallUninstall = { ok: true, configUntouched: true };

    const projectRoot = path.join(tmp, 'universal project');
    const sharedDir = path.join(projectRoot, '.agents', 'skills', 'legal-verifier');
    const projectArgs = ['--scope', 'project', '--project-dir', projectRoot, '--yes', '--json'];
    /** @param {'install'|'uninstall'} action */
    const sharedRun = async action => parseJsonOut(await runBin(smallBin, [action, ...projectArgs],
      { env: baseEnv, cwd: cleanCwd }), action + ' universal Skill');
    const shared = await sharedRun('install');
    assertTrue(shared.skillDir === sharedDir && !shared.managesMcp && fs.existsSync(path.join(sharedDir, 'SKILL.md'))
      && fs.readdirSync(path.join(sharedDir, 'examples')).length === 3
      && fs.readdirSync(projectRoot).join() === '.agents' && fs.existsSync(shared.receiptPath), '项目首次安装应仅写入通用 Skill 和安装记录');
    assertTrue(!(await sharedRun('install')).changed, '通用 Skill 重装应复用原位置');
    const removedShared = await sharedRun('uninstall');
    assertTrue(removedShared.removedFiles.length === 4 && !fs.existsSync(shared.receiptPath)
      && !fs.existsSync(path.join(sharedDir, 'SKILL.md')), '项目级自动卸载未移除通用 Skill 和记录');
    report.checks.universalSkillInstallUpgradeUninstall = { ok: true, examples: 3, managedMcp: false };

    // 第 74/75 项：真实二进制 config set save-reports 与 report list/show/clean 隔离闭环（仅在显式 --summary 时落盘）
    const repEnv = { ...baseEnv, SIZHI_CONFIG_DIR: path.join(tmp, 'report-policy-prefs') };
    const repCommonArgs = ['--base-url', httpSrv.url, '--cache-dir', cacheDir];
    const policyOn = parseJsonOut(await runBin(smallBin, ['config', 'set', 'save-reports', 'on'], { env: repEnv, cwd: cleanCwd }), 'save-reports on');
    assertTrue(policyOn.saveReports === true, 'config set save-reports on 未生效');
    const sum1 = parseJsonOut(await runBin(smallBin, ['selfcheck', PASS_EX, '--summary', ...repCommonArgs], { env: repEnv, cwd: cleanCwd }), 'selfcheck --summary');
    assertTrue(sum1.storage === 'file' && typeof sum1.reportId === 'string', `开启保存后 --summary 应返回文件存储摘要：${JSON.stringify(sum1).slice(0, 200)}`);
    const plainFull = await runBin(smallBin, ['selfcheck', PASS_EX, '--compact', ...repCommonArgs], { env: repEnv, cwd: cleanCwd });
    const plainFullJ = parseJsonOut(plainFull, 'selfcheck --compact with save on');
    assertTrue(plainFullJ.reportHash === sum1.reportHash, '完整输出 reportHash 应与摘要一致');
    const listed1 = parseJsonOut(await runBin(smallBin, ['report', 'list'], { env: repEnv, cwd: cleanCwd }), 'report list');
    assertTrue(Array.isArray(listed1) && listed1.length === 1 && listed1[0].id === sum1.reportId, '非 --summary 输出不得另落盘报告（list 应恰为 1 份）');
    const shown1 = parseJsonOut(await runBin(smallBin, ['report', 'show', sum1.reportId, '--summary'], { env: repEnv, cwd: cleanCwd }), 'report show');
    assertTrue(shown1.reportHash === sum1.reportHash, 'report show 跨进程读回哈希不一致');
    const dryClean = parseJsonOut(await runBin(smallBin, ['report', 'clean', '--dry-run'], { env: repEnv, cwd: cleanCwd }), 'report clean --dry-run');
    assertTrue(dryClean.wouldDelete.includes(sum1.reportId), 'clean --dry-run 须预览目标报告');
    const doClean = parseJsonOut(await runBin(smallBin, ['report', 'clean', '--yes'], { env: repEnv, cwd: cleanCwd }), 'report clean --yes');
    assertTrue(doClean.deleted === 1, 'clean --yes 应删除 1 份报告');
    await runBin(smallBin, ['config', 'set', 'save-reports', 'off'], { env: repEnv, cwd: cleanCwd });
    const listedAfterOff = parseJsonOut(await runBin(smallBin, ['report', 'list'], { env: repEnv, cwd: cleanCwd }), 'report list after off');
    assertTrue(Array.isArray(listedAfterOff) && listedAfterOff.length === 0, 'clean 并关闭保存后 report list 应为空');
    report.checks.reportCliSummaryAndStorage = { ok: true, crossProcessReadBack: true, cleanVerified: true };

    // 真实二进制 install -> 用写出的 MCP 配置拉起 stdio 官方客户端 -> uninstall 还原
    const cfgDir = path.join(tmp, 'fake-agent-cfg');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'mcp.json');
    const skillDir = path.join(cfgDir, 'skills');
    const origCfg = { mcpServers: { other: { command: '/usr/bin/true', args: [] } } };
    fs.writeFileSync(cfgPath, JSON.stringify(origCfg, null, 2) + '\n');
    const inst = await runBin(smallBin, ['install', '--with-mcp', '--config', cfgPath, '--skill-dir', skillDir, '--executable', smallBin, '--agent', 'auto', '--yes'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(inst.code === 0, `二进制 install 失败：${inst.stderr}\n${inst.stdout}`);
    const writtenCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assertTrue(writtenCfg.mcpServers.sizhi.command === smallBin && path.isAbsolute(writtenCfg.mcpServers.sizhi.command), 'install 写入 command 非可执行绝对路径');
    assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')), 'install 未写入 SKILL.md');
    for (const ex of ['selfcheck.example.json', 'selfcheck.reject.example.json', 'selfcheck.elimination.example.json']) {
      assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/examples', ex)), `二进制 install 未写入内置示例 ${ex}`);
    }

    await withMcpClient({
      command: writtenCfg.mcpServers.sizhi.command,
      args: writtenCfg.mcpServers.sizhi.args,
      env: { ...cleanEnv(homeDir, tmp), SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: cacheDir, SIZHI_BASE_URL: httpSrv.url },
      cwd: cleanCwd,
    }, async (client) => {
      const runRes = await client.callTool({ name: 'legal_run_model', arguments: { modelId: ART42, args: [15, 'negated'] } });
      const parsed = parseTool(runRes);
      assertTrue(parsed.run && parsed.run.status === 'ok', '通过 install 配置拉起的 MCP 模型真算失败');
    });

    const uninst = await runBin(smallBin, ['uninstall', '--config', cfgPath, '--skill-dir', skillDir, '--yes'], { env: baseEnv, cwd: cleanCwd });
    assertTrue(uninst.code === 0 && JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.sizhi === undefined, `二进制 uninstall 未移除条目：${uninst.stderr}\n${uninst.stdout}`);
    assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/SKILL.md')) === false, '二进制 uninstall 未清理 SKILL.md');
    assertTrue(fs.existsSync(path.join(skillDir, 'legal-verifier/examples/selfcheck.elimination.example.json')) === false, '二进制 uninstall 未清理消元示例文件');
    const uninstallCheck = { ok: true, preservedOther: Boolean(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).mcpServers.other) };
    report.checks.realBinaryInstallMcpUninstall = uninstallCheck;
    assertTrue(uninstallCheck.preservedOther, 'uninstall 误删其他 MCP 条目');

}

/**
 * @param {Pick<import('./package-types.ts').CheckContext, 'summary' | 'report'> & { bin:string, cwd:string, env:Record<string,string> }} context
 */
async function verifyExtensions({ bin, cwd, env, summary, report }) {
  const server = await startRuntimeOnlyStaticServer({ publicDir: path.join(ROOT, 'public') });
  const online = { ...env, SIZHI_BASE_URL: server.url, SIZHI_OFFLINE: '0' };
  /** @param {string[]} args */
  const call = async (args, settings = env) => {
    const result = await runBin(bin, [...args, '--json'], { cwd, env: settings });
    assertTrue(result.code === 0, `独立组件核验未完成 ${args.slice(0, 3).join(' ')}`);
    return parseJsonOut(result, args[0]);
  };
  /** @param {string} id */
  const status = async id => (await call(['component', 'status', id])).components[0];
  /** @param {string} id */
  const remove = id => call(['component', 'remove', id, '--yes']);
  try {
    for (const id of extensions) {
      const before = server.requestedPaths.length;
      await call(['component', 'install', id, '--yes'], online);
      assertTrue(server.requestedPaths.length > before && (await status(id)).installed, `独立在线安装失败 ${id}`);
      await remove(id);
      assertTrue((await status(id)).state === 'missing', `未移除 ${id}`);
    }
  } finally { await server.close(); }
  for (const id of extensions) {
    const archive = summary.extensions?.[id];
    assertTrue(archive, `缺少 ${id} 组件包`);
    const file = path.resolve(ROOT, archive);
    for (const action of ['install', 'update']) {
      const item = await call(['component', action, id, '--from-file', file, '--yes']);
      assertTrue(item.ok && (await status(id)).installed, `本地导入或更新未生效 ${id}`);
    }
  }
  const sqlite = await call(['search', '哺乳', '--engine', 'sqlite-fts5', '--limit', '2']);
  assertTrue(sqlite.engine === 'sqlite-fts5' && sqlite.articleHits.length > 0, '独立 SQLite 执行失败');
  const { snapshot } = await proofFixture(await getNodeWasmBridge(), 'days', 22);
  const file = path.join(cwd, 'isolated-rule.json');
  fs.writeFileSync(file, JSON.stringify(snapshot));
  const result = await runBin(bin, ['prove', file, '--known-nat', '--strict-equivalence', '--z3', '--offline'], { env, cwd });
  const proof = parseJsonOut(result, '独立证明组件');
  assertTrue(result.code === 1 && proof.kernel.status === 'unproved' && proof.solver.status === 'sampled'
    && proof.kernel.obligations[0]?.witness?.strategy === 'hit', '独立 Z3 或证明组件没有参与核验');
  for (const id of extensions) {
    assertTrue((await status(id)).installed, '卸载误伤其他组件');
    await remove(id);
    assertTrue((await status(id)).state === 'missing', '移除组件未生效');
  }
  report.checks.extensions = { online: true, localImport: true, update: true, executed: extensions, removed: true };
}

/** @param {import('./package-types.ts').CheckContext} context */
async function verifyOffline(context) {
  let requests = 0;
  const guard = http.createServer((_req, res) => { requests++; res.writeHead(503).end(); });
  guard.listen(0, '127.0.0.1');
  await once(guard, 'listening');
  try {
    const address = guard.address();
    if (!address || typeof address === 'string') throw new Error('未取得离线测试端口。');
    await offlineChecks(context, `http://127.0.0.1:${address.port}/`);
    context.report.checks.offlineOriginRequests = requests;
    assertTrue(requests === 0, '离线交付物访问了配置的远端资源地址。');
  } finally {
    guard.closeAllConnections();
    await new Promise(resolve => guard.close(resolve));
  }
}

/**
 * @param {import('./package-types.ts').CheckContext} context
 * @param {string} remote
 */
async function offlineChecks({ tmp, summary, binName, report }, remote) {
    const homeDir = path.join(tmp, 'isolated-home');
    const cleanCwd = path.join(tmp, 'isolated-cwd');
    fs.mkdirSync(cleanCwd);
    fs.mkdirSync(homeDir);
    // ---------------- 离线包：拷贝完整目录到隔离位置，同级 resources/ 直接离线 ----------------
    const offlineIsoParent = path.join(tmp, 'offline-iso');
    fs.mkdirSync(offlineIsoParent, { recursive: true });
    const offlineCopy = path.join(offlineIsoParent, 'offline-bundle');
    fs.cpSync(summary.offlineStageDir, offlineCopy, { recursive: true });
    const isolated = checkResources(path.join(offlineCopy, 'resources'), summary.profile, currentRelease);
    if (summary.profile === 'standard') {
      for (const ext of ['model-data/search-sqlite', 'wasm-z3', 'proof']) {
        assertTrue(!fs.existsSync(path.join(offlineCopy, 'resources', ext)), `标准版不应内置 ${ext}`);
      }
    }
    assertTrue(isolated.identity === summary.resourceIdentity, '离线包清单身份与打包记录不符');
    const offBin = path.join(offlineCopy, binName);
    const offPackEnv = { ...cleanEnv(homeDir, tmp), SIZHI_OFFLINE: '1', SIZHI_BASE_URL: remote };

    const isolatedEnv = { ...offPackEnv, SIZHI_OFFLINE: '1', SIZHI_CACHE_DIR: path.join(homeDir, 'offline-cache'),
      SIZHI_CONFIG_DIR: path.join(homeDir, 'settings') };
    /** @param {string[]} args */
    const invoke = args => runBin(offBin, [...args, '--json'], { env: isolatedEnv, cwd: cleanCwd });
    /**
     * @type {{ components: ReturnType<typeof import('../adapters/node-component-service.ts').describeComponent>[] }}
     */
    const state = parseJsonOut(await invoke(['component', 'status']), '离线组件状态');
    assertTrue(state.components.length === 3 && state.components.every(row => row.state === (summary.profile === 'full' ? 'bundled' : 'missing')),
      '离线包的内置组件不符合规格');
    const scan = parseJsonOut(await invoke(['search', '哺乳', '--scope', 'articles', '--limit', '2']), '独立 Scan');
    assertTrue(scan.engine === 'scan' && scan.articleHits?.length > 0, '初始默认不是可用的 Scan');
    const gaps = parseJsonOut(await invoke(['gaps', '--model', GAPS_SEED_MODEL]), '独立查漏');
    assertTrue(gaps.strictEnabled === false && typeof gaps.strictGapCount === 'number', '离线查漏不可用');
    const explicit = await invoke(['search', '哺乳', '--scope', 'articles', '--engine', 'sqlite-fts5']);
    if (summary.profile === 'full') {
      assertTrue(explicit.code === 0 && parseJsonOut(explicit, '内置 SQLite').engine === 'sqlite-fts5', '内置 SQLite 不可用');
      const bridge = await getNodeWasmBridge();
      const file = path.join(cleanCwd, 'rule.json');
      const results = [];
      for (const days of [20, 22]) {
        const { snapshot } = await proofFixture(bridge, 'days', days);
        fs.writeFileSync(file, JSON.stringify(snapshot));
        const result = await runBin(offBin, ['prove', file, '--known-nat', '--strict-equivalence', '--offline',
          ...(days === 22 ? ['--z3'] : [])], { env: offPackEnv, cwd: cleanCwd });
        /** @type {import('../lib/proof/run.ts').ProofReport} */
        const proof = parseJsonOut(result, '隔离证明组件');
        if (days === 20) assertTrue(result.code === 0 && proof.kernel.status === 'proved', '完整离线包未能证明 20 天分支');
        else {
          const cases = proof.search?.nodes[0].summary.cases.map(c => c.input.days).sort().join(',');
          assertTrue(result.code === 1 && proof.kernel.status === 'unproved' && cases === '21,22'
            && proof.kernel.obligations[0]?.witness?.strategy === 'hit' && proof.solver.status === 'sampled', '完整离线包反例未确认');
        }
        results.push(proof.kernel.status);
      }
      report.checks.proof = results;
    } else {
      assertTrue(explicit.code !== 0, '标准版未安装时显式请求 SQLite 不应成功');
      if (summary.extensions) await verifyExtensions({ bin: offBin, cwd: cleanCwd, env: isolatedEnv, summary, report });
    }
    await withMcpClient({ command: offBin, args: ['mcp', '--offline'], env: isolatedEnv, cwd: cleanCwd }, async client => {
      const res = await client.callTool({ name: 'legal_selfcheck', arguments: { request: JSON.parse(fs.readFileSync(PASS_EX, 'utf8')) } });
      assertTrue(!res.isError && parseTool(res).overall === 'pass', '隔离离线包 MCP 核验未通过');
    });
    report.checks.offlineTasks = { scan: true, gaps: true, mcp: true, sqlite: explicit.code === 0 };
    const buildStats = parseJsonOut(await runBin(offBin, ['--version', '--json'], { env: offPackEnv, cwd: cleanCwd }), '版本和构建统计');
    assertTrue(buildStats.applicationVersion === PKG.version && buildStats.upstreamCommit === isolated.upstreamCommit
      && buildStats.stats.models === isolated.stats.models, '源码、程序与清单版本不同');
    const ofPassRun = await runBin(offBin, ['selfcheck', PASS_EX, '--compact', '--offline'], { env: offPackEnv, cwd: cleanCwd });
    /** @type {import('../lib/selfcheck/types.ts').SelfCheckReport} */
    const ofPass = parseJsonOut(ofPassRun, '离线包 --offline selfcheck');
    const qvOk = ofPass.checks?.find((c) => c.code === 'quote-verbatim')?.ok === true;
    report.checks.fullOfflinePass = { code: ofPassRun.code, overall: ofPass.overall, quoteVerbatimOk: qvOk };
    assertTrue(ofPassRun.code === 0 && ofPass.overall === 'pass' && qvOk, `离线包 --offline 自证/法条核验未通过：${ofPassRun.stderr.slice(0, 200)}`);

    // 离线包 serve 冒烟：随机端口启动，无 token 401，带 token /api/run 正常
    const child = spawn(offBin, ['serve', '--port', '0', '--offline'], {
      cwd: cleanCwd,
      env: offPackEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serveStderr = '';
    child.stderr.on('data', (c) => { serveStderr += c.toString(); });
    try {
      const { address, token } = await readyService(child, 12_000);
      const noAuth = await fetch(`${address}/api/models`);
      assertTrue(noAuth.status === 401, `离线包 serve 无 token 未返回 401：${noAuth.status}`);
      const withAuth = await fetch(`${address}/api/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: ART42, args: [35, 'negated'] }),
      });
      const j = await withAuth.json();
      assertTrue(withAuth.status === 200 && j.status === 'ok' && j.result === 'established', '离线包 serve /api/run 失败');
      assertTrue(!serveStderr.includes('未知远程客户端命令'), '离线 serve 混入双入口错误');
      const oHtml = await fetch(`${address}/`);
      const oHtmlTxt = await oHtml.text();
      assertTrue(oHtml.status === 200 && oHtmlTxt.includes('<script'), '离线包 serve 首页未返回打包网页');
      const oIdx = await fetch(`${address}/model-data/models-index.json`);
      const oIdxJ = parseModelsIndex(await oIdx.json());
      assertTrue(oIdx.status === 200 && oIdxJ.models.length === summary.stats.models && oIdxJ.models.some(m => m.id === ART42 && m.conclusion), '离线包 serve 断网 /model-data/models-index.json 不可用');
      /** @param {string} endpoint */
      const request = async (endpoint) => fetch(`${address}/${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
      /** @param {string} engine */
      const search = async (engine) => request('api/search?q=' + encodeURIComponent('哺乳') + '&engine=' + engine + '&scope=articles');
      const scan = await (await search('scan')).json();
      assertTrue(scan.engine === 'scan' && scan.articleHits.length > 0, '离线 Scan 检索失败');
      const sqlite = await search('sqlite-fts5');
      const sqliteResult = await sqlite.json();
      if (summary.profile === 'full') {
        assertTrue(sqlite.ok && sqliteResult.engine === 'sqlite-fts5' && sqliteResult.articleHits.length > 0, '完整包 SQLite 不可用');
      } else {
        assertTrue(!sqlite.ok && /sqlite/i.test(JSON.stringify(sqliteResult)), '标准包缺 SQLite 时应给出明确提示');
      }
      for (const name of ['model-data/law-basis.json', 'model-data/graph-pack-index.json', 'model-data/search-packs/models-text.json.gz', 'wasm/wasm-packs.json']) {
        const response = await request(name);
        assertTrue(response.ok && (await response.arrayBuffer()).byteLength === isolated.files[name].bytes, `离线资源路由错误 ${name}`);
      }
      for (const name of ['qa-data/manifest.json', 'model-data/catalog.json', 'model-data/archive.txt']) {
        assertTrue((await request(name)).status === 404, `不得提供非运行文件 ${name}`);
      }
      report.checks.offlineServe = { profile: summary.profile, ok: true, unauthStatus: noAuth.status, authedRunResult: j.result, ui200: true, offlineModelIndexOk: true };
    } finally {
      await stopService(child, 'SIGKILL');
    }
}

/** @param {...string} dirs */
function assertNoLocalPublicOrResources(...dirs) {
  for (const d of dirs) {
    for (const bad of ['public/model-data', 'resources', 'qa-data']) {
      if (fs.existsSync(path.join(d, bad))) throw new Error(`干净目录断言失败：${d} 不应含 ${bad}`);
    }
  }
}

/**
 * @param {unknown} cond
 * @param {string} msg
 * @returns {asserts cond}
 */
function assertTrue(cond, msg) {
  if (!cond) throw new Error(msg);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--profile');
  verifyPackagedExecutables({ profile: i === -1 ? undefined : process.argv[i + 1] || 'missing' })
    .then((rep) => {
      fs.mkdirSync(path.join(ROOT, 'release-dist'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'release-dist/exe-verification-report.json'), JSON.stringify(rep, null, 2), 'utf8');
      console.log('[verify:exe] 全部通过：\n' + JSON.stringify(rep.checks, null, 2));
    })
    .catch((e) => {
      console.error(`[verify:exe] 失败：${deliveryDiagnostic(e)}`);
      process.exit(1);
    });
}
