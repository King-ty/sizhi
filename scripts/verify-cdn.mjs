#!/usr/bin/env node
// Verify Agent 免装 exe CDN 模式：给定静态资源基 URL，在没有任何本地 public/model-data/resources 的干净目录下，
// 完成模型搜索、取参数 spec、run、selfcheck pass/rejected、法条引文核验，分包缓存复用且不访问 qa-data。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createNodeRemoteClient } from '../adapters/node-remote-client.ts';
import { startRuntimeOnlyStaticServer } from './verify-exe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART42 = 'CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit';
const PASS_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.example.json');
const REJ_EX = path.join(ROOT, 'skills/legal-verifier/examples/selfcheck.reject.example.json');

export async function verifyCdnMode() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-cdn-clean-'));
  const cleanCwd = path.join(tmp, 'clean-work');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(cleanCwd, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  for (const bad of ['public', 'public/model-data', 'resources', 'model-data', 'qa-data']) {
    if (fs.existsSync(path.join(cleanCwd, bad))) throw new Error(`干净工作目录断言失败：存在 ${bad}`);
  }

  const srv = await startRuntimeOnlyStaticServer();
  /** @type {{ ok: boolean, checks: Record<string, object> }} */
  const result = { ok: false, checks: {} };

  try {
    const passReq = JSON.parse(fs.readFileSync(PASS_EX, 'utf8'));
    const rejReq = JSON.parse(fs.readFileSync(REJ_EX, 'utf8'));
    const cacheDir = path.join(tmp, 'disk-cache');

    // 1. 程序化客户端（磁盘缓存模式，cwd 为干净空目录）
    const prevCwd = process.cwd();
    process.chdir(cleanCwd);
    try {
      const client = await createNodeRemoteClient({ baseUrl: srv.url, cacheDir, useMemoryCache: false });
      const list = await client.listModels({ text: 'art42GeneralTimeLimit', limit: 10 });
      if (!list.some((m) => m.id === ART42)) throw new Error('CDN listModels 搜索未找到目标模型');
      result.checks.listModels = { matched: list.length };

      const spec = await client.getModelSpec(ART42);
      if (!Array.isArray(spec.params) || !Array.isArray(spec.assumptions) || !Array.isArray(spec.externalFactsArr)) {
        throw new Error('CDN getModelSpec 缺少参数或原文说明数组');
      }
      result.checks.getModelSpec = { paramCount: spec.params.length, name0: spec.params[0]?.name };

      const r35 = await client.run(ART42, [35, 'negated']);
      const r15 = await client.run(ART42, [15, 'negated']);
      if (r35.status !== 'ok' || r35.result !== 'established' || r15.status !== 'ok' || r15.result !== 'negated') {
        throw new Error(`CDN run 实算结果异常：${JSON.stringify(r35)} / ${JSON.stringify(r15)}`);
      }
      result.checks.run = { '35_negated': r35.result, '15_negated': r15.result };

      const passRep = await client.selfCheck(passReq);
      const rejRep = await client.selfCheck(rejReq);
      if (passRep.overall !== 'pass' || rejRep.overall !== 'rejected') {
        throw new Error(`CDN selfcheck 未得到预期 pass/rejected：${passRep.overall}/${rejRep.overall}`);
      }
      const qv = passRep.checks.find((c) => c.code === 'quote-verbatim');
      if (!qv || !qv.ok) throw new Error('CDN selfcheck 中法条引文核验未通过');
      result.checks.selfCheck = { pass: passRep.overall, rejected: rejRep.overall, reportHashLen: passRep.reportHash.length, quoteCheckOk: qv.ok };

      const qvPass = await client.verifyQuote(passReq.quotes);
      const qvBad = await client.verifyQuote([{ citation: '《中华人民共和国行政许可法》第四十二条', text: '行政机关可以在任何情况下无限期拖延作出许可决定。' }]);
      if (qvPass.failCount !== 0 || qvBad.failCount !== 1) {
        throw new Error(`CDN verifyQuote 正反核验异常：${JSON.stringify({ pass: qvPass.passCount, bad: qvBad.failCount })}`);
      }
      result.checks.verifyQuote = { validPass: qvPass.passCount, invalidFail: qvBad.failCount };

      // 分包缓存复用：重复 run 同包模型不再新增 .wasm 下载
      const wasmReqsBeforeRepeat = srv.requestedPaths.filter((p) => p.endsWith('.wasm')).length;
      for (let i = 0; i < 5; i += 1) {
        await client.run(ART42, [10 + i, 'negated']);
      }
      const wasmReqsAfterRepeat = srv.requestedPaths.filter((p) => p.endsWith('.wasm')).length;
      if (wasmReqsAfterRepeat !== wasmReqsBeforeRepeat) {
        throw new Error(`分包缓存未复用：重复运行导致 .wasm 请求从 ${wasmReqsBeforeRepeat} 增至 ${wasmReqsAfterRepeat}`);
      }
      result.checks.diskCacheReuse = { wasmDownloadsFirst: wasmReqsBeforeRepeat, wasmDownloadsAfter5Runs: wasmReqsAfterRepeat };
    } finally {
      process.chdir(prevCwd);
    }

    // 磁盘缓存目录本身二次冷启动 --offline 离线复用
    const offlineClient = await createNodeRemoteClient({ baseUrl: srv.url, cacheDir, offline: true, useMemoryCache: false });
    const offRep = await offlineClient.selfCheck(passReq);
    if (offRep.overall !== 'pass') throw new Error('CDN 磁盘缓存 offline 二次冷启动未 pass');
    result.checks.offlineColdStartCacheReuse = { overall: offRep.overall };

    // 2. 纯内存模式（不写任何磁盘缓存文件）
    const memWork = path.join(tmp, 'pure-memory-cwd');
    fs.mkdirSync(memWork, { recursive: true });
    const prevCwd2 = process.cwd();
    process.chdir(memWork);
    try {
      const memClient = await createNodeRemoteClient({ baseUrl: srv.url, useMemoryCache: true });
      const mr1 = await memClient.run(ART42, [35, 'negated']);
      if (mr1.status !== 'ok' || mr1.result !== 'established') throw new Error('纯内存客户端首次 run 失败');
      const memWarm = await memClient.selfCheck(passReq);
      if (memWarm.overall !== 'pass') throw new Error('纯内存客户端预热 selfCheck 未 pass');
      const wasmReqsAfterFirst = srv.requestedPaths.filter((p) => p.endsWith('.wasm')).length;
      await memClient.run(ART42, [15, 'negated']);
      await memClient.run(ART42, [654321, 'negated']);
      const memRep = await memClient.selfCheck(passReq);
      if (memRep.overall !== 'pass') throw new Error('纯内存客户端 selfCheck 未 pass');
      const wasmReqsAfterMore = srv.requestedPaths.filter((p) => p.endsWith('.wasm')).length;
      if (wasmReqsAfterMore !== wasmReqsAfterFirst) {
        throw new Error(`纯内存分包缓存未复用：.wasm 请求从 ${wasmReqsAfterFirst} 增至 ${wasmReqsAfterMore}`);
      }
      result.checks.memoryCacheMode = {
        wasmDownloadsInitial: wasmReqsAfterFirst,
        wasmDownloadsAfterExtraRunsAndSelfCheck: wasmReqsAfterMore,
        filesWrittenInCwd: fs.readdirSync(memWork).length,
        selfCheck: memRep.overall,
      };
      if (fs.readdirSync(memWork).length !== 0) throw new Error('纯内存模式在 cwd 写入了文件');
    } finally {
      process.chdir(prevCwd2);
    }

    // 3. 远程客户端 CLI 子进程（干净 cwd + 无 Node PATH 外的环境，node 路径显式）
    const cliCache = path.join(tmp, 'cli-cache');
    const cliFile = path.join(ROOT, 'client/index.mjs');
    const cliEnv = { PATH: '/usr/bin:/bin', HOME: homeDir };
    /** @param {string[]} args */
    const runCli = (args) => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', cliFile, ...args, '--base-url', srv.url, '--cache-dir', cliCache], {
        cwd: cleanCwd,
        env: cliEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      /** @type {Buffer[]} */
      const outs = [];
      /** @type {Buffer[]} */
      const errs = [];
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 60_000);
      child.stdout.on('data', (c) => outs.push(c));
      child.stderr.on('data', (c) => errs.push(c));
      child.on('error', (e) => { clearTimeout(timer); resolve({ status: null, stdout: '', stderr: String(e.message || e) }); });
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ status, stdout: Buffer.concat(outs).toString('utf8'), stderr: Buffer.concat(errs).toString('utf8') });
      });
    });
    const cPass = await runCli(['selfcheck', PASS_EX]);
    const cRej = await runCli(['selfcheck', REJ_EX]);
    const cRun = await runCli(['run', ART42, JSON.stringify([15, 'negated'])]);
    if (cPass.status !== 0 || JSON.parse(cPass.stdout).overall !== 'pass') {
      throw new Error(`远程客户端 CLI selfcheck pass 失败：${cPass.status} ${cPass.stderr.slice(0, 200)}`);
    }
    if (cRej.status !== 1 || JSON.parse(cRej.stdout).overall !== 'rejected') {
      throw new Error(`远程客户端 CLI selfcheck reject 退出码/结果异常：${cRej.status}`);
    }
    if (cRun.status !== 0 || JSON.parse(cRun.stdout).result !== 'negated') {
      throw new Error(`远程客户端 CLI run 失败：${cRun.status} ${cRun.stderr.slice(0, 200)}`);
    }
    result.checks.remoteCliSubprocess = { passCode: cPass.status, rejectCode: cRej.status, runResult: JSON.parse(cRun.stdout).result };

    // 4. 检查全程没有任何访问 qa-data 或胖清单/预计算/向量的请求
    const forbiddenReqs = srv.requestedPaths.filter((p) => /manifest\.json|catalog\.json|summary\.json|precompute-|verification-vectors|qa-data/.test(p));
    if (forbiddenReqs.length > 0) throw new Error(`客户端访问了禁用的 qa/胖清单路径：${forbiddenReqs.join(', ')}`);
    result.checks.noQaDataAccess = { forbiddenRequests: forbiddenReqs.length, totalHttpRequests: srv.requestedPaths.length };

    result.ok = true;
    return result;
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyCdnMode()
    .then((r) => {
      fs.mkdirSync(path.join(ROOT, 'release-dist'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'release-dist/cdn-verification-report.json'), JSON.stringify(r, null, 2), 'utf8');
      console.log('[verify:cdn] 全部通过：\n' + JSON.stringify(r.checks, null, 2));
    })
    .catch((e) => {
      console.error(`[verify:cdn] 失败：${e?.stack || e?.message || e}`);
      process.exit(1);
    });
}
