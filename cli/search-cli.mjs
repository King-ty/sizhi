// CLI subcommands: sizhi search, sizhi gaps, sizhi search-engine (install/status/remove).
// Exit codes: search 0 ok (incl. 0 hits) / 2 error; gaps non-strict 0 / strict 0 pass, 1 strictOk=false / 2 error;
// search-engine install|remove non-interactive without --yes exit 1 (zero writes), dry-run 0.

import fs from 'node:fs';
import { locationSummary } from '../lib/search/locator.ts';
import { accessFailure } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { unknownField } from '../lib/bridge/field-names.ts';
import { searchInput, gapsInput, readBoolean, readInteger, parseInput, gapsSchema } from '../adapters/request-schema.ts';
import readline from 'node:readline';
import { createSearchGraphRuntime } from './search-graph-runtime.mjs';
import {
  fetchSqliteInstallPlanFromSource,
  getInstalledSqliteInfo,
  inspectSqliteOfflineTarball,
  installSqliteFromSource,
  installSqliteFromTarball,
  removeSqliteEngine,
  resolveTargetInstallDir,
  SQLITE_ENGINE_FILES,
} from './search-engine-install.mjs';
import { resolveNodeResourceSource } from './node-runtime.mjs';
import { formatArticleDisplay } from '../lib/graph/types.ts';
import { GUIDANCE_KIND_LABELS } from '../lib/search/guidance.ts';

function getStreams(io = {}) {
  const inStream = io.inStream || process.stdin;
  const outStream = io.outStream || process.stdout;
  const errStream = io.errStream || process.stderr;
  return {
    inStream,
    outStream,
    errStream,
    writeOut: (s) => outStream.write(s),
    writeErr: (s) => errStream.write(s),
  };
}

function parseFlags(argv, { bools = new Set(), vals = new Set(), multi = new Set() } = {}) {
  const flags = Object.create(null);
  const positional = [];
  const keyOf = (a) => (a.startsWith('-') ? a.replace(/^--?/, '') : a);
  const hasBool = (key) => bools.has(key) || bools.has(`--${key}`);
  const hasVal = (key) => vals.has(key) || vals.has(`--${key}`);

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (raw.startsWith('-') && raw !== '-') {
      const eq = raw.indexOf('=');
      const flagPart = eq >= 0 ? raw.slice(0, eq) : raw;
      const inlineVal = eq >= 0 ? raw.slice(eq + 1) : undefined;
      const canonical = flagPart.replace(/^-y$/, '--yes');
      const k = keyOf(canonical);
      if (Object.hasOwn(flags, k) && !multi.has(k) && !multi.has(canonical)) throw new Error(`重复参数 ${canonical}`);
      if (hasBool(k)) {
        if (inlineVal === undefined && ['false', 'true'].includes(argv[i + 1])) {
          throw new Error(`布尔开关请写作 ${canonical}=${argv[i + 1]}；字面关键词可放在 -- 之后`);
        }
        flags[k] = inlineVal === undefined ? true : readBoolean(canonical, inlineVal);
      } else if (hasVal(k)) {
        const val = inlineVal !== undefined ? inlineVal : argv[++i];
        if (val === undefined || !val.trim() || (inlineVal === undefined && val.startsWith('--'))) throw new Error(`参数 ${canonical} 缺少取值`);
        if (multi.has(k) || multi.has(canonical)) {
          if (!Array.isArray(flags[k])) flags[k] = [];
          flags[k].push(val);
        } else {
          flags[k] = val;
        }
      } else {
        throw new Error(unknownField(flagPart, [...bools, ...vals].map(k => `--${k}`)));
      }
    } else {
      positional.push(raw);
    }
  }
  return { flags, positional };
}

function bridgeOptsFromFlags(flags) {
  const b = {};
  if (flags.offline) b.offline = true;
  if (flags['base-url']) b.baseUrl = flags['base-url'];
  if (flags['cache-dir']) b.cacheDir = flags['cache-dir'];
  if (flags['resources-dir']) b.resourcesDir = flags['resources-dir'];
  return b;
}

function formatMb(bytes) {
  if (!bytes && bytes !== 0) return '未知';
  return `${(bytes / 1024 / 1024).toFixed(2)} MB（${bytes} 字节）`;
}

function formatSearchHuman(res) {
  const engineLabel = res.engine === 'sqlite-fts5' ? 'SQLite FTS5 索引（sqlite-fts5）' : '原文精确扫描（scan）';
  const scopeLabel = res.scope === 'models' ? '仅模型说明' : res.scope === 'articles' ? '仅法条正文' : '法条正文与模型说明';
  const lines = [
    '司直全文检索结果',
    `  引擎：${engineLabel}`,
    `  查询：「${res.query}」  范围：${scopeLabel}`,
    `  本次返回：法条 ${res.articleHits.length} 条、模型 ${res.modelHits.length} 条（匹配统计见 stats：扫描候选 ${res.stats?.scannedRecords ?? 0}，匹配${res.stats.exact ? '共' : '至少'} ${res.stats.matchedRecords}）`,
  ];
  for (const [name, page] of [['法条', res.page.articles], ['模型', res.page.models]]) {
    if (!page) continue;
    lines.push(`  ${name}${page.total !== undefined ? `共 ${page.total} 条` : `至少 ${page.lowerBound} 条`}${page.hasMore ? `，下一页 --offset ${page.nextOffset}` : ''}`);
  }
  if (res.location) {
    lines.push(locationSummary(res.location));
    for (const title of res.location.candidates ?? []) lines.push(`  《${title}》`);
  }
  if (res.articleHits.length > 0) {
    lines.push('', '【法条命中】');
    res.articleHits.forEach((h, i) => {
      lines.push(`  ${i + 1}. 《${h.lawTitle}》${h.article ? formatArticleDisplay(h.article) : '（文档级来源）'}${h.edition ? `（版次 ${h.edition}）` : ''}`);
      lines.push(`     片段：${h.snippet}`);
      lines.push(`     命中原因：${h.matchReason}（得分 ${h.score}）`);
      lines.push(`     语料文件：${h.ref}`);
      if (h.source) lines.push(`     原件 SHA-256 ${h.source.sha256} · UTF-16 [${h.source.start}, ${h.source.end})`);
    });
  }
  if (res.modelHits.length > 0) {
    lines.push('', '【模型说明命中】');
    res.modelHits.forEach((h, i) => {
      lines.push(`  ${i + 1}. ${h.modelId}（《${h.lawTitle}》${formatArticleDisplay(h.article)}${h.paragraph ? ` 第${h.paragraph}款` : ''}）${h.supported === false ? ' 暂不可算' : ''}`);
      lines.push(`     片段：${h.snippet}`);
      lines.push(`     命中原因：${h.matchReason}（得分 ${h.score}）`);
    });
  }
  if (res.related) {
    lines.push('', '【其他条款提及或同条其他款】不计入直接命中');
    for (const h of [...res.related.articleHits, ...res.related.modelHits]) {
      lines.push(`  《${h.lawTitle}》${formatArticleDisplay(h.article)} ${h.modelId || h.ref} · ${h.matchReason}`);
    }
  }
  if (res.crossArticleHints?.length) {
    lines.push('', '【跨条线索】没有同条完整匹配，以下线索不计入命中或自证依据。');
    for (const hint of res.crossArticleHints) {
      lines.push(`  《${hint.lawTitle}》 ${hint.edition}`);
      for (const t of hint.terms) lines.push(`     ${t.term} · ${t.articles.map(formatArticleDisplay).join('、')}（共 ${t.total} 条）`);
    }
  } else if (!res.location && res.articleHits.length === 0 && res.modelHits.length === 0) {
    lines.push('', '未检索到命中结果（0 命中属于正常结果，可换关键词或放宽 --law-title / --scope）。');
  }
  if (Array.isArray(res.guidance)) {
    lines.push('', '【上位法核对提示（仅提示，不改变 selfcheck 四关与 pass/rejected）】');
    if (res.guidance.length === 0) {
      lines.push('  本次未触发明文制定依据或场景核对提示（不代表上位法已穷尽核对）。');
    }
    res.guidance.forEach((g, i) => {
      lines.push(`  ${i + 1}. [${GUIDANCE_KIND_LABELS[g.kind] || g.kind}] ${g.reason}`);
      if (g.clause) lines.push(`     制定依据原句：「${g.clause}」`);
      lines.push(`     说明：${g.note}`);
      if (g.suggestedCall) {
        lines.push(`     建议补查命令：sizhi search "${g.suggestedCall.query}" --law-title "${g.suggestedCall.lawTitle}" --exact-law-title`);
      }
    });
  }
  return lines.join('\n') + '\n';
}

const GAP_KIND_LABELS = {
  'supporting-source': '作者显式支撑法源（supporting）',
  'scope-note-mention': '模型说明提及条文',
  'article-citation': '法条引用关联',
};

function formatGapsHuman(res) {
  const lines = [
    '司直关系图查漏报告',
    `  输入模型数：${res.inputModelCount}，已检查：${res.checkedModelIds.length}`,
    ...(!res.complete ? [`  查漏未完成，无效模型 ID：${res.invalidModelIds.join('、')}。请更正后重新检查全部模型。`] : []),
    `  判定模式：${res.strictEnabled ? '严格模式（strict=true，仅统计已映射的显式 supporting 未覆盖关联）' : '非严格提示模式（strict=false，仅作关联缺漏提示，未作严格判定）'}`,
    `  strictOk：${res.strictOk === null ? 'null（未作严格判定）' : String(res.strictOk)}`,
    `  严格相关未覆盖缺口数 strictGapCount：${res.strictGapCount}`,
    `  缺口总数：${res.totalGaps}（本次展示 ${res.gapCount}${res.truncated ? '，已按 limit 截断' : ''}）`,
  ];
  for (let i = 0; i < res.gaps.length; i += 1) {
    const g = res.gaps[i];
    lines.push('', `  缺口 ${i + 1} [${GAP_KIND_LABELS[g.kind] || g.kind}]${g.strictRelevant ? '（计入严格口径）' : '（仅提示）'}`);
    lines.push(`     目标条文：《${g.targetLawTitle}》${formatArticleDisplay(g.targetArticle)}`);
    lines.push(`     目标键：${g.targetArticleKey}`);
    lines.push(`     触发模型：${g.triggeredByModelIds.join('、')}`);
    const edgeEv = g.edges.find((e) => e.evidence)?.evidence;
    if (edgeEv) lines.push(`     关系说明：${edgeEv}`);
    if (g.candidateModels.length > 0) {
      lines.push(`     候选补充模型（共 ${g.totalCandidateModels} 个未选候选模型，本次列出前 ${g.candidateModels.length} 个）：`);
      for (const c of g.candidateModels) {
        lines.push(`       - ${c.modelId}${c.lawTitle ? `（《${c.lawTitle}》${formatArticleDisplay(c.article)}）` : ''}${c.summary ? `：${c.summary}` : ''}`);
      }
    } else {
      lines.push(`     候选补充模型：无（候选模型总数 ${g.totalCandidateModels}，可能均已包含在输入中或该条文暂无对应模型）`);
    }
  }
  lines.push('', '【说明与边界】');
  for (const n of res.notes || []) lines.push(`  - ${n}`);
  return lines.join('\n') + '\n';
}

export async function runSearchCli(argv = [], io = {}) {
  const { writeOut, writeErr } = getStreams(io);
  let jsonMode = argv.includes('--json');
  try {
    const { flags, positional } = parseFlags(argv, {
      bools: new Set(['offline', 'json', 'exact-law-title', 'no-guidance', 'exact-total']),
      vals: new Set(['query', 'engine', 'scope', 'law-title', 'edition', 'limit', 'offset', 'install-dir', 'cache-dir', 'base-url', 'resources-dir']),
    });
    jsonMode = Boolean(flags.json);
    const query = flags.query !== undefined ? [flags.query, ...positional].join(' ') : positional.join(' ');
    if (!query || !query.trim()) throw new Error('搜索关键词不能为空。用法：sizhi search <关键词...> [--engine scan|sqlite-fts5] [--scope all|models|articles] [--json]');
    const { request, engine } = searchInput({
      query, scope: flags.scope, engine: flags.engine, lawTitle: flags['law-title'],
      edition: flags.edition, exactTotal: flags['exact-total'],
      exactLawTitle: flags['exact-law-title'], includeGuidance: !flags['no-guidance'],
      limit: readInteger('--limit', flags.limit), offset: readInteger('--offset', flags.offset),
    });
    const rt = createSearchGraphRuntime({ root: io.root, bridgeOpts: bridgeOptsFromFlags(flags), installDir: flags['install-dir'] });
    const res = await rt.runSearch(request, engine);
    if (jsonMode) writeOut(JSON.stringify(res) + '\n');
    else writeOut(formatSearchHuman(res));
    return 0;
  } catch (e) {
    const pending = pendingDownload(e) ?? accessFailure();
    if (pending) {
      writeErr(JSON.stringify(pending.toJSON()) + '\n');
      return 2;
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (jsonMode) writeOut(JSON.stringify({ ok: false, error: msg }) + '\n');
    else writeErr(`搜索失败：${msg}\n`);
    return 2;
  }
}

async function readStdinAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function runGapsCli(argv = [], io = {}) {
  const { writeOut, writeErr } = getStreams(io);
  let jsonMode = argv.includes('--json');
  try {
    const { flags, positional } = parseFlags(argv, {
      bools: new Set(['strict', 'json', 'offline', 'stdin']),
      vals: new Set(['model', 'bundle', 'max-depth', 'limit', 'per-gap-limit', 'install-dir', 'cache-dir', 'base-url', 'resources-dir']),
      multi: new Set(['model']),
    });
    jsonMode = Boolean(flags.json);
    const ids = new Set();
    const pushIds = (val) => {
      for (const part of String(val || '').split(',')) {
        const s = part.trim();
        if (s) ids.add(s);
      }
    };
    for (const m of flags.model || []) pushIds(m);
    for (const p of positional) pushIds(p);

    if (flags.bundle) {
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(flags.bundle, 'utf8')); } catch (e) { throw new Error(`读取或解析论据包文件失败（--bundle ${flags.bundle}）：${e instanceof Error ? e.message : String(e)}`); }
      const { bundle } = parseInput(gapsSchema, { bundle: parsed?.request ?? parsed });
      for (const c of bundle.claims) ids.add(c.modelId);
    }
    if (flags.stdin) {
      const raw = (await readStdinAll(io.inStream || process.stdin)).trim();
      if (raw) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch { throw new Error('--stdin 输入不是合法 JSON'); }
        const data = Array.isArray(parsed) ? { modelIds: parsed }
          : parsed?.claims ? { bundle: parsed } : parsed;
        const { modelIds, bundle } = parseInput(gapsSchema.pick({ modelIds: true, bundle: true }), data);
        for (const id of modelIds ?? []) ids.add(id);
        for (const c of bundle?.claims ?? []) ids.add(c.modelId);
      }
    }

    const request = gapsInput({
      modelIds: [...ids], strict: flags.strict, maxDepth: readInteger('--max-depth', flags['max-depth']),
      limit: readInteger('--limit', flags.limit), perGapModelLimit: readInteger('--per-gap-limit', flags['per-gap-limit']),
    });
    const rt = createSearchGraphRuntime({ root: io.root, bridgeOpts: bridgeOptsFromFlags(flags), installDir: flags['install-dir'] });
    const res = await rt.runCheckGaps(request);
    if (jsonMode) writeOut(JSON.stringify(res) + '\n');
    else writeOut(formatGapsHuman(res));
    return request.strict ? (res.strictOk ? 0 : 1) : 0;
  } catch (e) {
    const pending = pendingDownload(e) ?? accessFailure();
    if (pending) {
      writeErr(JSON.stringify(pending.toJSON()) + '\n');
      return 2;
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (jsonMode) writeOut(JSON.stringify({ ok: false, error: msg }) + '\n');
    else writeErr(`查漏失败：${msg}\n`);
    return 2;
  }
}

function askTtyConfirm(inStream, outStream, question, io) {
  if (typeof io.askFn === 'function') return Promise.resolve(io.askFn(question));
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: inStream, output: outStream });
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans);
    });
  });
}

export async function runSearchEngineManageCli(argv = [], io = {}) {
  const { writeOut, writeErr, inStream, outStream } = getStreams(io);
  let jsonMode = argv.includes('--json');
  try {
    const action = argv[0] || '';
    if (!['install', 'status', 'remove'].includes(action)) {
      writeErr('用法：sizhi search-engine <install|status|remove> [sqlite] [--install-dir <目录>] [--from-file <离线包.tar.gz>] [--yes] [--dry-run] [--json]\n');
      return 2;
    }
    const rest = argv.slice(1);
    let target = 'sqlite';
    if (rest[0] && !rest[0].startsWith('-')) {
      target = rest[0];
      rest.shift();
    }
    if (target !== 'sqlite') {
      writeErr(`目前仅支持管理 sqlite 检索引擎（收到：${target}）\n`);
      return 2;
    }

    const { flags } = parseFlags(rest, {
      bools: new Set(['yes', 'y', 'dry-run', 'json', 'offline']),
      vals: new Set(['install-dir', 'from-file', 'cache-dir', 'base-url', 'resources-dir']),
    });
    jsonMode = Boolean(flags.json);
    const yes = Boolean(flags.yes || flags.y);
    const dryRun = Boolean(flags['dry-run']);
    const bridgeOpts = bridgeOptsFromFlags(flags);
    const targetDirInfo = resolveTargetInstallDir({ installDir: flags['install-dir'], bridgeOpts });
    const installDir = targetDirInfo.installDir;
    const isTTY = io.isTTY !== undefined ? Boolean(io.isTTY) : Boolean(inStream.isTTY && outStream.isTTY);

    if (action === 'status') {
      const info = getInstalledSqliteInfo(installDir);
      const rt = createSearchGraphRuntime({ root: io.root, bridgeOpts, ...(flags['install-dir'] ? { installDir } : {}) });
      const scan = await rt.getScanAvailability();
      const obj = {
        ok: true,
        defaultEngine: 'scan',
        scan: { available: scan.available, articleCount: scan.articleCount || 0, modelCount: scan.modelCount || 0, upstreamCommit: scan.upstreamCommit || '' },
        sqliteInstalled: info.installed,
        sqliteBroken: Boolean(info.broken && !info.installed),
        installDir: info.installDir,
        installedUpstreamCommit: info.upstreamCommit || '',
        sizeBytes: info.sizeBytes,
      };
      if (jsonMode) {
        writeOut(JSON.stringify(obj) + '\n');
      } else {
        writeOut([
          '司直检索引擎状态',
          '  默认检索引擎：scan（原文内存精确扫描，开箱即用、无需安装）',
          `  默认原文检索包：${scan.available ? `可用（法条 ${scan.articleCount} 条、模型说明 ${scan.modelCount} 条，语料版本 ${scan.upstreamCommit}）` : `当前资源源未发布（${scan.error || '不可用'}）`}`,
          `  SQLite FTS5 可选引擎：${info.installed ? '已安装且文件完整（可在本地离线使用）' : info.broken ? '安装目录存在残留/不完整文件，建议重新执行一键安装' : '未安装（可选）'}`,
          `  安装目录：${info.installDir}`,
          `  已安装索引上游版本：${info.upstreamCommit || '（未安装）'}`,
          `  安装文件占用字节数：${info.sizeBytes}（${formatMb(info.sizeBytes)}）`,
          info.installed
            ? `  使用方式：sizhi search 哺乳 --engine sqlite-fts5${targetDirInfo.explicit ? ` --install-dir "${installDir}"` : ''}`
            : `  一键安装命令：sizhi search-engine install sqlite${targetDirInfo.explicit ? ` --install-dir "${installDir}"` : ''}（交互终端直接确认，非交互加 --yes）`,
          '',
        ].join('\n'));
      }
      return 0;
    }

    if (action === 'install') {
      const fromFile = flags['from-file'];
      let previewInfo;
      let source = null;
      if (fromFile) {
        previewInfo = inspectSqliteOfflineTarball(fromFile);
      } else {
        source = resolveNodeResourceSource(io.root, bridgeOpts);
        previewInfo = await fetchSqliteInstallPlanFromSource(source);
      }
      const planObj = {
        action: 'install',
        engine: 'sqlite',
        installDir,
        mode: fromFile ? 'from-file' : 'online',
        source: fromFile ? `离线安装包 ${previewInfo.fileName}` : `资源源 ${source.name}`,
        files: SQLITE_ENGINE_FILES.map((f) => `${installDir}/model-data/search-sqlite/${f}`),
        estimatedBytes: fromFile ? previewInfo.bytes : previewInfo.totalDownloadBytes,
        upstreamCommit: fromFile ? '（离线包内 pack-index.json 自动读取并核对）' : previewInfo.upstreamCommit,
        sha256Check: fromFile ? '自动解包并核对包内 SHA256SUMS 与索引清单哈希（fail-closed），无需手动解压或复制文件' : '下载时通过资源哈希清单与 pack-index.json 双重 SHA-256 校验（fail-closed），原子写入',
      };
      const planText = [
        '【SQLite FTS5 检索引擎一键安装计划】',
        `  安装方式：${planObj.mode === 'from-file' ? '离线安装包一键导入（免手动解压/复制）' : '在线一键下载安装'}`,
        `  安装来源：${planObj.source}`,
        `  目标安装目录：${installDir}`,
        `  写入文件（共 ${SQLITE_ENGINE_FILES.length} 个）：${SQLITE_ENGINE_FILES.join('、')}`,
        `  预计大小：${formatMb(planObj.estimatedBytes)}`,
        `  索引上游语料版本：${planObj.upstreamCommit}`,
        `  完整性保障：${planObj.sha256Check}`,
        `  后续使用：sizhi search 哺乳 --engine sqlite-fts5${targetDirInfo.explicit ? ` --install-dir "${installDir}"` : ''}`,
      ].join('\n');

      if (dryRun) {
        if (jsonMode) writeOut(JSON.stringify({ ok: true, dryRun: true, plan: planObj }) + '\n');
        else writeOut(`${planText}\n（--dry-run 预览结束，本次未做任何写入）\n`);
        return 0;
      }

      const confirmed = yes;
      if (!confirmed && !isTTY) {
        if (jsonMode) writeOut(JSON.stringify({ ok: false, requiresYes: true, plan: planObj, error: '非交互环境执行安装必须显式传 --yes 确认' }) + '\n');
        else writeOut(`${planText}\n非交互环境执行安装必须显式加 --yes 确认（可先加 --dry-run 预览）。本次未做任何写入。\n`);
        return 1;
      }
      if (!confirmed && isTTY) {
        writeOut(`${planText}\n`);
        const ans = String(await askTtyConfirm(inStream, outStream, '确认按上述计划一键安装 SQLite FTS5 检索引擎？[y/N] ', io)).trim();
        if (!/^(y|yes)$/i.test(ans)) {
          writeOut('已取消安装（未做任何写入）。\n');
          return 1;
        }
      }

      const result = fromFile
        ? installSqliteFromTarball({ installRoot: installDir, fromFile })
        : await installSqliteFromSource({ installRoot: installDir, source });

      if (jsonMode) writeOut(JSON.stringify({ ok: true, ...result }) + '\n');
      else {
        writeOut([
          '',
          '一键安装完成！SQLite FTS5 检索引擎已就绪并通过全部哈希校验。',
          `  安装目录：${result.installDir}`,
          `  上游语料版本：${result.upstreamCommit}`,
          `  实际写入总字节数：${result.sizeBytes}（${formatMb(result.sizeBytes)}）`,
          `  现在即可离线使用：sizhi search 哺乳 --engine sqlite-fts5${targetDirInfo.explicit ? ` --install-dir "${result.installDir}"` : ''}（也可在 MCP 调 legal_search 传 engine: "sqlite-fts5"）`,
          '',
        ].join('\n'));
      }
      return 0;
    }

    // action === 'remove'
    const before = getInstalledSqliteInfo(installDir);
    if (!before.installed) {
      if (jsonMode) writeOut(JSON.stringify({ ok: true, removed: false, message: 'SQLite 检索引擎未安装或记录不存在，无需移除', installDir }) + '\n');
      else writeOut(`当前安装目录未安装完整的 SQLite FTS5 检索引擎（${installDir}），无需移除。\n`);
      return 0;
    }
    const rmPlanText = [
      '【SQLite FTS5 检索引擎移除计划】',
      `  安装目录：${installDir}`,
      `  将删除：installed.json 记录的 ${Object.keys(before.files).length} 个索引/WASM 文件与 installed.json（目录内其他用户文件一律保留）`,
      `  预计释放空间：${formatMb(before.sizeBytes)}`,
    ].join('\n');
    if (dryRun) {
      if (jsonMode) writeOut(JSON.stringify({ ok: true, dryRun: true, action: 'remove', installDir }) + '\n');
      else writeOut(`${rmPlanText}\n（--dry-run 预览结束，本次未删除任何文件）\n`);
      return 0;
    }
    if (!yes && !isTTY) {
      if (jsonMode) writeOut(JSON.stringify({ ok: false, requiresYes: true, action: 'remove', installDir, error: '非交互环境执行移除必须显式传 --yes 确认' }) + '\n');
      else writeOut(`${rmPlanText}\n非交互环境执行移除必须显式加 --yes 确认。本次未删除任何文件。\n`);
      return 1;
    }
    if (!yes && isTTY) {
      writeOut(`${rmPlanText}\n`);
      const ans = String(await askTtyConfirm(inStream, outStream, '确认移除上述目录中已安装的 SQLite FTS5 文件？[y/N] ', io)).trim();
      if (!/^(y|yes)$/i.test(ans)) {
        writeOut('已取消移除（未删除任何文件）。\n');
        return 1;
      }
    }
    const r = removeSqliteEngine(installDir);
    if (jsonMode) writeOut(JSON.stringify(r) + '\n');
    else writeOut(`移除完成：已删除 ${r.removedCount} 个已安装文件，${installDir} 内其他文件均已保留（现在可继续使用默认 scan 检索引擎）。\n`);
    return 0;
  } catch (e) {
    const pending = pendingDownload(e) ?? accessFailure();
    if (pending) {
      writeErr(JSON.stringify(pending.toJSON()) + '\n');
      return 2;
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (jsonMode) writeOut(JSON.stringify({ ok: false, error: msg }) + '\n');
    else writeErr(`search-engine 执行失败：${msg}\n`);
    return 2;
  }
}
