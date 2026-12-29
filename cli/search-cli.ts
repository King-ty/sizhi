import { parseExactJson } from '../lib/bridge/model-arguments.ts';
// CLI subcommands: sizhi search, sizhi gaps, sizhi search-engine (install/status/remove).
// Exit codes: search 0 ok (incl. 0 hits) / 2 error; gaps non-strict 0 / strict 0 pass, 1 strictOk=false / 2 error;
// search-engine install|remove non-interactive without --yes exit 1 (zero writes), dry-run 0.

import fs from 'node:fs';
import { locationSummary } from '../lib/search/locator.ts';
import { accessFailure } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { unknownField } from '../lib/bridge/field-names.ts';
import { searchInput, gapsInput, readBoolean, readInteger, parseInput, gapsSchema } from './request-schema.ts';
import { createSearchGraphRuntime } from './search-graph-runtime.ts';
import { formatArticleDisplay } from '../lib/graph/types.ts';
import { GUIDANCE_KIND_LABELS } from '../lib/search/guidance.ts';

import type { CliIO, BridgeOptions } from './contracts.ts';
import type { SearchResponse } from '../lib/search/types.ts';
import type { CheckGapsResponse } from '../lib/graph/types.ts';

export function getStreams(io: CliIO = {}) {
  const inStream = io.inStream || process.stdin;
  const outStream = io.outStream || process.stdout;
  const errStream = io.errStream || process.stderr;
  return {
    inStream,
    outStream,
    errStream,
    writeOut: (s: string) => outStream.write(s),
    writeErr: (s: string) => errStream.write(s),
  };
}

interface FlagSpec<B extends string, V extends string, M extends string> {
  bools?: ReadonlySet<B>;
  vals?: ReadonlySet<V>;
  multi?: ReadonlySet<M>;
}

export function parseFlags<B extends string = never, V extends string = never, M extends V = never>(
  argv: string[], spec?: FlagSpec<B, V, M>,
): { positional: string[]; flags: Partial<Record<B, boolean> & Record<Exclude<V, M>, string> & Record<M, string[]>> };
export function parseFlags(argv: string[], {
  bools = new Set(), vals = new Set(), multi = new Set(),
}: FlagSpec<string, string, string> = {}): { positional: string[]; flags: Partial<Record<string, string | boolean | string[]>> } {
  const flags: Record<string, boolean | string | string[]> = Object.create(null);
  const positional: string[] = [];
  const keyOf = (a: string) => (a.startsWith('-') ? a.replace(/^--?/, '') : a);
  const hasBool = (key: string) => bools.has(key) || bools.has(`--${key}`);
  const hasVal = (key: string) => vals.has(key) || vals.has(`--${key}`);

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
          const previous = flags[k];
          if (Array.isArray(previous)) previous.push(val);
          else flags[k] = [val];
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

export function bridgeOptsFromFlags(flags: {
  offline?: boolean; 'base-url'?: string; 'cache-dir'?: string; 'resources-dir'?: string;
}) {
  const b: BridgeOptions = {};
  if (flags.offline) b.offline = true;
  if (flags['base-url']) b.baseUrl = flags['base-url'];
  if (flags['cache-dir']) b.cacheDir = flags['cache-dir'];
  if (flags['resources-dir']) b.resourcesDir = flags['resources-dir'];
  return b;
}

function formatSearchHuman(res: SearchResponse) {
  const engineLabel = res.engine === 'sqlite-fts5' ? 'SQLite FTS5 索引（sqlite-fts5）' : '原文精确扫描（scan）';
  const scopeLabel = res.scope === 'models' ? '仅模型说明' : res.scope === 'articles' ? '仅法条正文' : '法条正文与模型说明';
  const lines = [
    '司直全文检索结果',
    ...(res.engineFallback ? [`  偏好 SQLite 暂不可用，已改用同版 Scan，偏好保留。${res.engineFallback.reason}`] : []),
    `  引擎：${engineLabel}`,
    `  查询：「${res.query}」  范围：${scopeLabel}`,
    `  本次返回：法条 ${res.articleHits.length} 条、模型 ${res.modelHits.length} 条（匹配统计见 stats：扫描候选 ${res.stats?.scannedRecords ?? 0}，匹配${res.stats.exact ? '共' : '至少'} ${res.stats.matchedRecords}）`,
  ];
  for (const [name, page] of [['法条', res.page.articles], ['模型', res.page.models]] as const) {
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
      lines.push(`  《${h.lawTitle}》${formatArticleDisplay(h.article)} ${'modelId' in h ? h.modelId : h.ref} · ${h.matchReason}`);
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

function formatGapsHuman(res: CheckGapsResponse) {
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

export async function runSearchCli(argv: string[] = [], io: CliIO = {}) {
  const { writeOut, writeErr } = getStreams(io);
  let jsonMode = argv.includes('--json');
  try {
    const { flags, positional } = parseFlags(argv, {
      bools: new Set(['offline', 'json', 'exact-law-title', 'no-guidance', 'exact-total'] as const),
      vals: new Set(['query', 'engine', 'scope', 'law-title', 'edition', 'limit', 'offset', 'install-dir', 'cache-dir', 'base-url', 'resources-dir'] as const),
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

async function readStdinAll(stream: NodeJS.ReadableStream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function runGapsCli(argv: string[] = [], io: CliIO = {}) {
  const { writeOut, writeErr } = getStreams(io);
  let jsonMode = argv.includes('--json');
  try {
    const { flags, positional } = parseFlags(argv, {
      bools: new Set(['strict', 'json', 'offline', 'stdin'] as const),
      vals: new Set(['model', 'bundle', 'max-depth', 'limit', 'per-gap-limit', 'install-dir', 'cache-dir', 'base-url', 'resources-dir'] as const),
      multi: new Set(['model'] as const),
    });
    jsonMode = Boolean(flags.json);
    const ids = new Set<string>();
    const pushIds = (val: string) => {
      for (const part of String(val || '').split(',')) {
        const s = part.trim();
        if (s) ids.add(s);
      }
    };
    for (const m of flags.model || []) pushIds(m);
    for (const p of positional) pushIds(p);

    if (flags.bundle) {
      let parsed;
      try { parsed = parseExactJson(fs.readFileSync(flags.bundle, 'utf8')); } catch (e) { throw new Error(`读取或解析论据包文件失败（--bundle ${flags.bundle}）：${e instanceof Error ? e.message : String(e)}`); }
      const { bundle } = parseInput(gapsSchema, { bundle: parsed && typeof parsed === 'object' && 'request' in parsed ? parsed.request : parsed });
      if (!bundle) throw new Error('论据包文件中缺少 bundle');
      for (const c of bundle.claims) ids.add(c.modelId);
    }
    if (flags.stdin) {
      const raw = (await readStdinAll(io.inStream || process.stdin)).trim();
      if (raw) {
        const parsed = parseExactJson(raw, '--stdin 输入不是合法 JSON');
        const data = Array.isArray(parsed) ? { modelIds: parsed }
          : parsed && typeof parsed === 'object' && 'claims' in parsed ? { bundle: parsed } : parsed;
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
