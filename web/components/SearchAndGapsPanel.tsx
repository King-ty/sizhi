import { modelQuoteLabel, primaryDescription, provisionLabel } from '../../lib/verify/primary-source.ts';
import { engineChoice } from '../../lib/resources/extensions.ts';
import { chooseEngine, defaultEngine } from '../web-components.ts';
import { localHost } from '../local-host.ts';
import { SearchPages } from './SearchPages.tsx';
import { locationSummary } from '../../lib/search/locator.ts';
import { editionLabel } from '../../lib/verify/edition.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import type { SearchRequest, SearchResponse, SearchSuggestedCall } from '../../lib/search/types.ts';
import { GUIDANCE_KIND_LABELS } from '../../lib/search/guidance.ts';
import { formatArticleDisplay, type CheckGapsResponse, type GapKind } from '../../lib/graph/types.ts';
import {
  getWebSqliteReadyFlag, getWebSearchIdleMs, setWebSearchIdleMs,
  installOrGetWebSqliteEngine,
  runWebCheckGaps,
  searchWithWebEngine,
} from '../search-graph-client.ts';

interface Props {
  initialQuery?: string;
  onComponents?: () => void;
  bridge: ModelBridge;
  currentModelId: string;
  onLoadModel: (modelId: string, origin: HTMLButtonElement) => void;
}

const GAP_KIND_LABEL: Record<GapKind, string> = {
  'supporting-source': '显式支撑法源',
  'scope-note-mention': '说明提及条文',
  'article-citation': '法条引用关联',
};

export function SearchAndGapsPanel({ bridge, currentModelId, onLoadModel, initialQuery, onComponents }: Props) {
  const [ftQuery, setFtQuery] = useState(initialQuery ?? '');
  const [ftScope, setFtScope] = useState<'all' | 'models' | 'articles'>('all');
  const [ftEngine, setFtEngine] = useState<'scan' | 'sqlite-fts5' | ''>('');
  const [askDefault, setAskDefault] = useState(false);
  const [ftLawFilter, setFtLawFilter] = useState('');
  const [idleMs, setIdleMs] = useState(getWebSearchIdleMs);
  const [ftGuidance, setFtGuidance] = useState(true);
  const [ftLoading, setFtLoading] = useState(false);
  const [ftResult, setFtResult] = useState<SearchResponse | null>(null);
  const [fallbackModels, setFallbackModels] = useState<Array<{ modelId: string; lawTitle: string; article: string }> | null>(null);
  const [ftRequest, setFtRequest] = useState<SearchRequest | null>(null);
  const searchRun = useRef(0);
  const [ftError, setFtError] = useState('');

  const [sqliteReady, setSqliteReady] = useState(false);
  const [sqliteCached, setSqliteCached] = useState(false);
  const [sqliteInstalling, setSqliteInstalling] = useState(false);
  const [sqliteProgress, setSqliteProgress] = useState('');
  const [sqliteError, setSqliteError] = useState('');

  // null means follow the selection. Even an intentionally empty manual list is preserved.
  const [manualIds, setManualIds] = useState<string | null>(null);
  const gapsInput = manualIds ?? currentModelId;
  const [gapsStrict, setGapsStrict] = useState(false);
  const [gapsLoading, setGapsLoading] = useState(false);
  const [gapsResult, setGapsResult] = useState<CheckGapsResponse | null>(null);
  const [gapsError, setGapsError] = useState('');
  const gapsRun = useRef(0);
  useLayoutEffect(() => {
    setGapsError('');
    setGapsResult(null);
    setGapsLoading(false);
    return () => { gapsRun.current += 1; };
  }, [gapsInput, gapsStrict, bridge]);

  const installSqlite = async (): Promise<boolean> => {
    setSqliteError('');
    setSqliteInstalling(true);
    setSqliteProgress('正在准备 SQLite FTS5 一键安装…');
    try {
      setSqliteCached(await installOrGetWebSqliteEngine((stage) => setSqliteProgress(stage)));
      setAskDefault((await defaultEngine()) !== 'sqlite-fts5');
      setSqliteReady(true);
      return true;
    } catch (e) {
      setSqliteReady(false);
      setSqliteError(`${e instanceof Error ? e.message : String(e)}（可改用原文精确扫描）`);
      return false;
    } finally {
      setSqliteInstalling(false);
    }
  };

  useLayoutEffect(() => {
    const invalidate = () => { setSqliteReady(false); setAskDefault(false); };
    window.addEventListener('sizhi-component', invalidate);
    return () => window.removeEventListener('sizhi-component', invalidate);
  }, []);

  const executeSearch = async (request: SearchRequest) => {
    const id = ++searchRun.current;
    setFtError('');
    setFallbackModels(null);
    setFtLoading(true);
    try {
      const out = await searchWithWebEngine(request, ftEngine || undefined, bridge);
      if (searchRun.current !== id) return;
      if (out.response) {
        setFtRequest(request);
        setFtResult(out.response);
        setFallbackModels(null);
      } else {
        setFtResult(null);
        setFallbackModels(out.fallbackModels);
      }
    } catch (e) {
      if (searchRun.current !== id) return;
      setFtError(e instanceof Error ? e.message : String(e));
      setFtResult(null);
    } finally {
      if (searchRun.current === id) setFtLoading(false);
    }
  };

  const runSearch = async () => {
    const q = ftQuery.trim();
    if (!q) {
      setFtError('请输入搜索关键词（例如：哺乳、第42条、不可抗力）');
      return;
    }
    await executeSearch({
      query: q,
      scope: ftScope,
      ...(ftLawFilter.trim() ? { lawTitle: ftLawFilter.trim(), exactLawTitle: true } : {}),
      includeGuidance: ftGuidance,
      limit: 20,
    });
  };

  const initialSearch = useRef(initialQuery ? runSearch : undefined);
  useLayoutEffect(() => {
    const launch = initialSearch.current;
    initialSearch.current = undefined;
    if (launch) void launch();
  }, []);

  const runFollowUp = async (sc: SearchSuggestedCall) => {
    setFtQuery(sc.query);
    setFtScope(sc.scope);
    setFtLawFilter(sc.lawTitle);
    await executeSearch({
      query: sc.query,
      scope: sc.scope,
      lawTitle: sc.lawTitle,
      exactLawTitle: true,
      includeGuidance: ftGuidance,
      limit: 20,
    });
  };

  const runGaps = async () => {
    setGapsError('');
    const runId = ++gapsRun.current;
    const raw = gapsInput.trim();
    const ids = [...new Set(raw.split(/[\s,，、]+/).map((s) => s.trim()).filter(Boolean))];
    if (ids.length === 0) {
      setGapsError('请先在下方选择一个模型，或在输入框填入至少一个模型 ID');
      setGapsResult(null);
      return;
    }
    setGapsResult(null);
    setGapsLoading(true);
    try {
      const res = await runWebCheckGaps({ modelIds: ids, strict: gapsStrict, maxDepth: 1, limit: 30, perGapModelLimit: 5 }, bridge);
      if (runId === gapsRun.current) setGapsResult(res);
    } catch (e) {
      if (runId !== gapsRun.current) return;
      setGapsResult(null);
      setGapsError(`图资源或查漏计算不可用：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (runId === gapsRun.current) setGapsLoading(false);
    }
  };

  const hasSearchOutput = ftResult !== null || fallbackModels !== null;

  return (
    <div className="search-graph-wrap" style={{ marginBottom: 16 }}>
      <section className="panel" data-testid="fulltext-search-card" style={{ marginBottom: 16 }}>
        <div className="row-between">
          <h2>全文检索（法条正文与模型说明）</h2>
          <span className="tag">中文条号与数字条号可互查</span>
        </div>
        <p className="muted small" style={{ marginTop: 0 }}>
          按关键词检索锁定语料 2 万余条文正文与全库模型说明（支持「第42条」自动等价「第四十二条」）。找到目标后可一键载入下方中文表单试算，或用关联查漏看是否遗漏相关条文。
        </p>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input
            type="search" aria-label="输入关键词"
            data-testid="ft-search-input"
            placeholder="输入关键词（如 哺乳、第42条、不可抗力）"
            value={ftQuery}
            onChange={(e) => setFtQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void runSearch(); }}
            style={{ flex: '1 1 260px', minWidth: 220 }}
          />
          <input type="search" data-testid="ft-law-title" aria-label="精确法名（可选）" placeholder="精确法名（可选）"
            value={ftLawFilter} style={{ flex: '1 1 190px', minWidth: 0 }} onChange={e => setFtLawFilter(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void runSearch(); }} />
          <select aria-label="检索范围" data-testid="ft-search-scope" value={ftScope} onChange={(e) => setFtScope(e.target.value as 'all' | 'models' | 'articles')}>
            <option value="all">范围：法条+模型</option>
            <option value="articles">范围：仅法条正文</option>
            <option value="models">范围：仅模型说明</option>
          </select>
          <select aria-label="检索引擎" data-testid="ft-search-engine" value={ftEngine} onChange={(e) => {
            const v = e.target.value as typeof ftEngine;
            searchRun.current++;
            setFtLoading(false);
            setFtResult(null);
            setFtError('');
            setFallbackModels(null);
            setFtEngine(v);
            if (v === 'scan') setSqliteError('');
          }}>
            <option value="">引擎：跟随{localHost ? '本机' : '浏览器'}设置</option>
            <option value="scan">引擎：原文精确扫描</option>
            <option value="sqlite-fts5">引擎：SQLite FTS5（可选）</option>
          </select>
          <label className="inline-label small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" data-testid="search-guidance-checkbox" checked={ftGuidance} onChange={(e) => setFtGuidance(e.target.checked)} />
            上位法核对提示
          </label>
          <button type="button" className="btn btn-primary" data-testid="ft-search-btn" disabled={ftLoading || sqliteInstalling} onClick={() => void runSearch()}>
            {ftLoading ? '检索中…' : '搜索'}
          </button>
        </div>
        {localHost ? <div className="row-between small muted" data-testid="local-search" style={{ marginTop: 8 }}>
          <span>使用本机检索服务，共用组件、语料和检索偏好。</span>
          {onComponents && <button className="text-action" type="button" onClick={onComponents}>管理本机组件</button>}
        </div> : <details className="small" style={{ marginTop: 8 }}>
          <summary>检索内存设置</summary>
          <label>连续空闲后释放检索内存
            <select data-testid="ft-idle-ms" value={idleMs} onChange={e => {
              const ms = Number(e.target.value);
              setWebSearchIdleMs(ms);
              setIdleMs(ms);
            }}>
              {[...new Set([60_000, 300_000, 900_000, 1_800_000, 0, idleMs])].map(ms =>
                <option key={ms} value={ms}>{ms ? `${ms / 60_000} 分钟` : '不自动释放'}</option>)}
            </select>
          </label>
          <span className="muted">保留已下载文件，下次查询时重新载入。</span>
        </details>}
        {ftLawFilter && (
          <div className="row-between" data-testid="ft-law-filter-chip" style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="tag">精确限定法名：《{ftLawFilter}》（不含实施条例等子串）</span>
            <button type="button" className="btn-small" data-testid="ft-clear-law-filter" onClick={() => setFtLawFilter('')}>清除法名限定</button>
          </div>
        )}

        {!localHost && ftEngine === 'sqlite-fts5' && (
          <div className="preset-panel" data-testid="sqlite-install-panel" style={{ marginTop: 8 }}>
            {sqliteReady || getWebSqliteReadyFlag() ? null : (
              <div className="small" style={{ marginBottom: 6 }}>
                普通查询仅按所选范围加载。一次性完整安装会校验 <code>sqlite3.wasm</code> 与法条/模型索引分包，逐文件核对 SHA-256 后在内存中只读加载，之后可在本机缓存复用。司直只记录「引擎已就绪」布尔标记，绝不记录任何搜索词或案情内容。
              </div>
            )}
            <div className="toolbar" style={{ gap: 8, alignItems: 'center' }}>
              <button type="button" className="btn btn-primary" data-testid="install-sqlite-btn" disabled={sqliteInstalling} onClick={() => void installSqlite()}>
                {sqliteInstalling ? '正在安装/加载…' : sqliteReady ? '重新校验并加载' : '一键安装并启用 SQLite FTS5'}
              </button>
              <button type="button" className="btn-small" onClick={() => setFtEngine('scan')}>本次用 Scan</button>
              {sqliteProgress && <span className="small muted">{sqliteProgress}</span>}
            </div>
            {sqliteReady && (
              <div className="small" style={{ color: 'var(--success)', marginTop: 6, fontWeight: 600 }} data-testid="sqlite-engine-status">
                SQLite FTS5 引擎已就绪{sqliteCached ? '（已缓存）' : '（仅本次）'}
              </div>
            )}
            {askDefault && <div className="toolbar small">
              <span>{engineChoice} 设为默认检索引擎吗？</span>
              <button type="button" className="btn-small" onClick={() => setAskDefault(false)}>保留当前设置</button>
              <button type="button" className="btn-small" onClick={() => void chooseEngine('sqlite-fts5')
                .then(() => { setAskDefault(false); setSqliteProgress('已设为默认引擎'); })
                .catch(e => setSqliteError(String(e)))}>设为默认</button>
            </div>}
            {sqliteError && (
              <div className="error-text small" data-testid="sqlite-engine-error" style={{ marginTop: 6 }}>{sqliteError}</div>
            )}
          </div>
        )}

        {ftError && <div className="error-text small" style={{ marginTop: 8 }} data-testid="ft-search-error">{ftError}</div>}

        <div data-testid="ft-search-results" style={{ marginTop: 10 }}>
          {hasSearchOutput && (
            <div className="row-between" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
              {ftResult ? (
                <>
                  <span className="tag tag-ok" data-testid="ft-search-engine-badge">
                    {ftResult.engine === 'sqlite-fts5' ? '引擎：SQLite FTS5' : '引擎：原文精确扫描'}
                  </span>
                  <span className="muted small">
                    「{ftResult.query}」本页展示法条 {ftResult.articleHits.length} 条、模型 {ftResult.modelHits.length} 条
                  </span>
                </>
              ) : (
                <span className="tag">基础模型名检索结果</span>
              )}
            </div>
          )}
          {ftResult?.engineFallback && <div className="warn-banner" data-testid="engine-fallback">
            偏好 SQLite 暂不可用，已使用同版 Scan，原偏好保留。{ftResult.engineFallback.reason}
          </div>}
          {ftResult && ftRequest && (!ftEngine || ftResult.engine === ftEngine) && <SearchPages
            result={ftResult} request={ftRequest} busy={ftLoading} search={executeSearch} />}
          {fallbackModels !== null && (
            <div className="warn-banner" data-testid="ft-search-fallback-notice">
              全文检索原文包未发布到当前站点，已自动回退到基础模型名检索
            </div>
          )}

          {ftResult?.location && <section data-testid="ft-location">
            <p>{locationSummary(ftResult.location)}</p>
            {ftResult.location.candidates?.map(title => <button type="button" key={title} className="btn-small"
              onClick={() => {
                const at = ftResult.location!;
                const query = `《${title}》${formatArticleDisplay(at.article.replace('之', '_'))}${at.paragraph ? `第${at.paragraph}款` : ''}`;
                setFtQuery(query);
                setFtLawFilter('');
                void executeSearch({ query, scope: ftScope, includeGuidance: ftGuidance, limit: 20 });
              }}>{title}</button>)}
          </section>}
          {ftResult && Array.isArray(ftResult.guidance) && ftResult.guidance.length > 0 && (
            <div className="preset-panel" data-testid="search-guidance-panel" style={{ marginBottom: 12 }}>
              <div className="row-between" style={{ marginBottom: 6 }}>
                <strong className="small">上位法核对提示（仅提示，不改变 selfcheck 判定）</strong>
                <span className="muted small">明文制定依据优先于场景通用建议</span>
              </div>
              {ftResult.guidance.map((g, idx) => (
                <div
                  key={`${g.kind}-${g.sourceLawTitle || ''}-${g.targetLawTitle}-${idx}`}
                  className="model-item"
                  data-testid="search-guidance-item"
                  data-kind={g.kind}
                  style={{ cursor: 'default', marginBottom: 6 }}
                >
                  <div className="row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className={`tag ${g.kind === 'statutory-basis' ? 'tag-warn' : ''}`}>{GUIDANCE_KIND_LABELS[g.kind]}</span>
                    {g.targetLawTitle
                      ? <strong className="small">建议核对：《{g.targetLawTitle}》</strong>
                      : <strong className="small">来源规范层级提醒</strong>}
                  </div>
                  <div className="small" style={{ marginTop: 4 }}>{g.reason}</div>
                  {g.clause && <div className="small muted" style={{ marginTop: 4 }}>制定依据原句：「{g.clause}」</div>}
                  <div className="muted small" style={{ marginTop: 4 }}>{g.note}</div>
                  {g.suggestedCall && (
                    <div style={{ marginTop: 6 }}>
                      <button
                        type="button"
                        className="btn-small"
                        data-testid="guidance-followup-btn"
                        disabled={ftLoading}
                        onClick={() => {
                          const sc = g.suggestedCall;
                          if (sc) void runFollowUp(sc);
                        }}
                      >
                        一键补查《{g.suggestedCall.lawTitle}》：{g.suggestedCall.query}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {ftResult && ftResult.articleHits.length > 0 && (
            <>
              <h3 style={{ marginTop: 4 }}>法条正文命中</h3>
              <div className="model-list" style={{ maxHeight: 360 }}>
                {ftResult.articleHits.map((h) => (
                  <div key={`${h.ref}#${h.source?.start}`} className="model-item" data-testid="ft-article-item" data-ref={h.ref} style={{ cursor: 'default' }}>
                    <div className="row-between">
                      <strong>{h.lawTitle}{h.article ? ` · ${formatArticleDisplay(h.article)}` : ' · 文档级来源'}</strong>
                      <span className="muted small">得分 {h.score}</span>
                    </div>
                    <div className="small" style={{ margin: '4px 0' }}>{h.snippet}</div>
                    <div className="muted small">{h.matchReason} · {h.ref}</div>
                    {h.source?.reconstruction && <div className="small">历史重建稿 · 底本 {h.source.reconstruction.base.edition}，
                      修正材料 {h.source.reconstruction.amendments.map(a => a.edition).join('、')}。尚未与独立整合本核对。</div>}
                    {h.source && <details className="small"><summary>{h.source.reconstruction ? '重建稿位置与摘要' : '原件位置与摘要'}</summary>
                      <div className="mono" style={{ overflowWrap: 'anywhere' }}>UTF-16 [{h.source.start}, {h.source.end}) · SHA-256 {h.source.sha256}</div>
                    </details>}
                  </div>
                ))}
              </div>
            </>
          )}

          {ftResult && ftResult.modelHits.length > 0 && (
            <>
              <h3>模型说明命中</h3>
              <div className="model-list" style={{ maxHeight: 360 }}>
                {ftResult.modelHits.map((m) => (
                  <div key={m.modelId} className="model-item" data-testid="ft-model-item" data-model-id={m.modelId}>
                    <div className="row-between">
                      <strong>{m.lawTitle} · {m.article === '0' ? provisionLabel(m) : formatArticleDisplay(m.article)}{m.paragraph && m.article !== '0' ? ` 第${m.paragraph}款` : ''}</strong>
                      {m.edition && <span className="muted small">版次 {editionLabel(m)}</span>}
                      {m.supported === false ? <span className="tag">暂不可算</span> :
                        <button type="button" className="btn-small" data-testid="ft-load-model-btn" onClick={e => onLoadModel(m.modelId, e.currentTarget)}>载入下方表单试算</button>}
                    </div>
                    <div className="small">{modelQuoteLabel(m)}。{primaryDescription(m.primarySource)}</div>
                    <div className="mono small">{m.modelId}</div>
                    <div className="small" style={{ marginTop: 4 }}>{m.snippet}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {fallbackModels !== null && (
            <div className="model-list" style={{ maxHeight: 360 }}>
              {fallbackModels.map((m) => (
                <div key={m.modelId} className="model-item" data-testid="ft-model-item" data-model-id={m.modelId}>
                  <div className="row-between">
                    <strong>{m.lawTitle}{m.article ? ` · 第 ${m.article} 条` : ''}</strong>
                    <button type="button" className="btn-small" data-testid="ft-load-model-btn" onClick={e => onLoadModel(m.modelId, e.currentTarget)}>载入下方表单试算</button>
                  </div>
                  <div className="mono small">{m.modelId}</div>
                </div>
              ))}
            </div>
          )}

          {ftResult?.related && <section data-testid="ft-related">
            <h3>相关条文与模型</h3>
            <p className="muted small">以下记录归属其他条款或未标明款号，不计入直接命中。</p>
            {[...ftResult.related.articleHits, ...ftResult.related.modelHits].map(h =>
              <div className="model-item" key={'modelId' in h ? h.modelId : `${h.ref}:${h.source?.start}`}>
                <strong>{h.lawTitle} · {formatArticleDisplay(h.article)}</strong>
                {'modelId' in h && <div className="small">{modelQuoteLabel(h)}。{primaryDescription(h.primarySource)}</div>}
                <div className="small">{h.matchReason} · {h.snippet}</div>
                <div className="mono small">{'modelId' in h ? h.modelId : h.ref}</div>
              </div>)}
          </section>}
          {!!ftResult?.crossArticleHints?.length && (
            <section data-testid="ft-cross-article">
              <h3>跨条线索</h3>
              <p className="muted small">没有同条完整匹配。以下线索不计入命中或自证依据。</p>
              {ftResult.crossArticleHints.map(h => <div className="model-item" key={h.lawKeys.join('|')}>
                <strong>{h.lawTitle} {h.edition}</strong>
                {h.terms.map(t => <div className="small" key={t.term}>{t.term} · {t.articles.map(formatArticleDisplay).join('、')}（共 {t.total} 条）</div>)}
              </div>)}
            </section>
          )}
          {hasSearchOutput && ftResult && !ftResult.location && !ftResult.crossArticleHints?.length && ftResult.articleHits.length === 0 && ftResult.modelHits.length === 0 && (
            <div className="muted small">未检索到匹配内容（可换关键词或调整范围）。</div>
          )}
        </div>
      </section>

      <section className="panel" data-testid="graph-gaps-card" style={{ marginBottom: 16 }}>
        <div className="row-between">
          <h2>关联查漏（法源关系图提示）</h2>
          <span className="tag">默认仅提示 · strict 仅看显式 supporting</span>
        </div>
        <p className="muted small" style={{ marginTop: 0 }}>
          基于上游作者显式 <code>supporting</code> 法源、条文引用与模型说明提及关系，检查所选论据模型是否漏掉了关联条文，并给出可补充模型候选。注意：图只覆盖已知关系，不构成法律要件无遗漏证明。
        </p>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <textarea
            rows={2}
            spellCheck={false}
            data-testid="gaps-model-input"
            value={gapsInput}
            aria-label="查漏模型 ID"
            placeholder="输入模型 ID，多个用换行、逗号或空格分隔"
            onChange={(e) => setManualIds(e.target.value)}
            style={{ flex: '1 1 320px', minWidth: 'min(100%, 240px)' }}
          />
          {manualIds === null ? (
            <span className="small muted" data-testid="gaps-following">跟随当前模型</span>
          ) : (
            <button type="button" className="btn-small" data-testid="gaps-follow"
              disabled={!currentModelId} onClick={() => setManualIds(null)}>使用当前模型</button>
          )}
          <label className="inline-label small">
            <input type="checkbox" data-testid="gaps-strict-checkbox" checked={gapsStrict} onChange={(e) => setGapsStrict(e.target.checked)} />
            严格模式（strict）
          </label>
          <button type="button" className="btn btn-primary" data-testid="run-gaps-btn" disabled={gapsLoading} onClick={() => void runGaps()}>
            {gapsLoading ? '检查中…' : '检查关联漏项'}
          </button>
        </div>

        <div data-testid="graph-gaps-result" style={{ marginTop: 10 }}>
          {gapsError && <div className="error-text small" data-testid="gaps-error">{gapsError}</div>}
          {gapsResult && (
            <>
              {!gapsResult.complete && (
                <div role="alert" className="error-text" data-testid="gaps-invalid">
                  查漏未完成。以下 ID 不在当前目录：{gapsResult.invalidModelIds.join('、')}。请修正后重新检查全部模型。
                </div>
              )}
              <div className={`tag ${!gapsResult.strictEnabled ? '' : gapsResult.strictOk ? 'tag-ok' : 'tag-warn'}`} data-testid="gaps-status" style={{ marginBottom: 6 }}>
                {gapsResult.strictEnabled
                  ? `严格模式（strict=true）：strictOk = ${String(gapsResult.strictOk)}，strictGapCount = ${gapsResult.strictGapCount}`
                  : '仅作关联缺漏提示（未启用严格判定），strictOk = null'}
              </div>
              <div className="small muted" style={{ marginBottom: 8 }}>
                输入 {gapsResult.inputModelCount} 个模型，已检查 {gapsResult.checkedModelIds.length} 个，共 {gapsResult.totalGaps} 项关联提示（本次显示 {gapsResult.gapCount} 项{gapsResult.truncated ? '，已截断' : ''}）；严格口径缺口 {gapsResult.strictGapCount} 项。
              </div>
              <div className="small mono" data-testid="gaps-checked-models">
                实际检查的模型：{gapsResult.checkedModelIds.join('、') || '无'}
              </div>
              {gapsResult.gaps.map((g) => (
                <div key={g.gapId} className="model-item" data-testid="gap-item" style={{ cursor: 'default', marginBottom: 8 }}>
                  <div className="row-between">
                    <strong>[{GAP_KIND_LABEL[g.kind]}] {g.targetLawTitle}{formatArticleDisplay(g.targetArticle) ? ` · ${formatArticleDisplay(g.targetArticle)}` : ''}</strong>
                    <span className={`tag ${g.strictRelevant ? 'tag-warn' : ''}`}>{g.strictRelevant ? '严格口径未覆盖' : '仅提示'}</span>
                  </div>
                  {g.edges[0]?.evidence && <div className="small muted" style={{ marginTop: 4 }}>说明/证据：{g.edges[0].evidence}</div>}
                  {g.candidateModels.length > 0 ? (
                    <div style={{ marginTop: 6 }}>
                      <div className="small muted">可补充候选模型（候选总数 {g.totalCandidateModels}，点选可载入下方查看）：</div>
                      {g.candidateModels.map((c) => (
                        <button type="button"
                          key={c.modelId}
                          className="small gap-candidate"
                          data-testid="gap-candidate"
                          data-model-id={c.modelId}
                          onClick={e => onLoadModel(c.modelId, e.currentTarget)}
                        >
                          <span className="mono">{c.modelId}</span>
                          {c.lawTitle ? ` · 《${c.lawTitle}》${formatArticleDisplay(c.article)}` : ''}
                          {c.summary ? ` — ${c.summary}` : ''}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="small muted" style={{ marginTop: 4 }}>无未选候选模型（候选总数 {g.totalCandidateModels}，或目标为未收录外部法源）。</div>
                  )}
                </div>
              ))}
              {gapsResult.gaps.length === 0 && (
                <div className="small" data-testid="gaps-empty">未在图已知关系内发现未覆盖关联（不代表法律要件已穷尽）</div>
              )}
              <ul className="muted small" style={{ paddingLeft: 18, marginTop: 8, marginBottom: 0 }}>
                {gapsResult.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
