import { lazy, Suspense, useState, useRef, useEffect } from 'react';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import type { DemoStory } from '../../lib/selfcheck/story-types.ts';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import { SelfCheckFailure } from '../../lib/selfcheck/failure.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { useRunGuard } from '../useRunGuard.ts';
import { makeWebLogicEvalFn } from '../wasm-loader.ts';
import type { useWebCorpus } from '../corpus-loader.ts';
import { SelfCheckReportView } from './SelfCheckReportView.tsx';

const SnapshotPanel = lazy(() => import('./SnapshotPanel.tsx'));

export interface ReviewDraft { text: string; report?: SelfCheckReport }
export interface ReviewSession {
  draft: ReviewDraft;
  change: (next: ReviewDraft) => void;
}
interface Props extends ReviewSession {
  story?: DemoStory;
  bridge: ModelBridge | null;
  resources: ReturnType<typeof useWebCorpus>;
}

export function ManualSelfCheck({ story, bridge, resources, draft, change }: Props) {
  const [snapshot, setSnapshot] = useState<'export' | 'replay'>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [proof, setProof] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const begin = useRunGuard();
  useEffect(() => () => pending.current?.abort(), []);
  const { corpus, resolver } = resources;
  const prefix = story ? 'manual' : 'review';

  const edit = (text: string) => {
    pending.current?.abort();
    begin();
    setLoading(false);
    setError('');
    change({ text });
  };

  const run = async () => {
    if (!bridge || !corpus || !resolver) return;
    pending.current?.abort();
    const active = begin();
    setError('');
    change({ text: draft.text });
    let parsed: unknown;
    try { parsed = parseExactJson(draft.text); }
    catch (e) {
      setError(`JSON 格式错误：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const report = await runSelfCheck(parsed, {
        bridge, logicEval: makeWebLogicEvalFn(), corpus, corpusResolver: resolver,
        dependenceProof: proof ? { signal: controller.signal, host: async () => {
          const [{ webProofHost }, { webResources }] = await Promise.all([
            import('../proof-host.ts'), import('../versioned-resources.ts'),
          ]);
          return webProofHost(webResources());
        }} : undefined,
      });
      if (active()) change({ text: draft.text, report });
    } catch (e) {
      if (active()) setError(e instanceof SelfCheckFailure
        ? `${e.stage === 'input' ? '输入有误' : '运行异常'} · ${e.message} 已完成 ${e.completedChecks.length} 项检查，本次没有核验结论。`
        : '运行异常，本次没有核验结论。');
    } finally { if (active()) setLoading(false); }
  };

  const importJson = async (file: File) => {
    pending.current?.abort();
    const active = begin();
    setLoading(false);
    setError('');
    try {
      const text = await file.text();
      if (active()) edit(text);
    } catch {
      if (active()) setError('无法读取所选文件，已保留原内容。');
    }
  };

  return (
    <section className="panel review-panel" data-testid={prefix + '-selfcheck-panel'}>
      <div className="no-print">
        <h2>{story ? '试改虚构案例' : '审阅论据包'}</h2>
        <p className="muted">{story ? '修改样例的参数、期望值、连接公式或引文，观察结果怎样变化。此处与工作台的输入互相独立。'
          : '粘贴 Agent 生成的 JSON，或从本机选择文件。切换功能会保留本次输入和报告，刷新或关闭页面后清除。'}</p>
        <details className="small" data-testid={prefix + '-period-help'}>
          <summary>证据怎么写自然日或工作日</summary>
          <p>仅当模型要求“同口径天数”或“同口径日序”时，在对应证据里加 period。自然日用 day，工作日用 workday。把下例中的实际记录和规则分别放入 caseMaterials。提交前核实该规则确实适用。</p>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify({
            argIndex: 0, materialId: '记录', excerpt: '审核实际用时共42个自然日。',
            period: { unit: 'day', basis: { materialId: '规则', excerpt: '本次审核期限按自然日计算。' } },
          }, null, 2)}</pre>
          <p>同组日序和天数使用同一口径。只有起止日期或“42 天”时须补充原文。系统不会换算节假日。</p>
        </details>
        {story && <div className="toolbar">
          <button type="button" className="btn" data-testid="manual-fill-pass" onClick={() => edit(JSON.stringify(story.manualPassBundle, null, 2))}>填入验证通过样例</button>
          <button type="button" className="btn" data-testid="manual-fill-reject" onClick={() => edit(JSON.stringify(story.manualRejectBundle, null, 2))}>填入打回重写样例</button>
        </div>}
        <textarea className="code-area" rows={story ? 14 : 10} data-testid={prefix + '-json-input'} aria-label="论据包 JSON"
          spellCheck={false} autoComplete="off" placeholder="粘贴包含结论、模型论据、连接公式和引文的 JSON…" value={draft.text}
          onChange={e => edit(e.target.value)} />
        <label className="small">
          <input type="checkbox" data-testid={prefix + '-prove'} checked={proof} disabled={loading}
            onChange={e => { setProof(e.target.checked); change({ text: draft.text }); }} />
          对未穷尽的参数尝试 Lean 证明（按需加载证明组件）
        </label>
        <div className="toolbar review-actions">
          <button type="button" className="btn-primary btn" data-testid={prefix + '-run-btn'} disabled={loading || !bridge || !corpus || !resolver || !draft.text.trim()} onClick={run}>
            {loading ? '正在核验…' : story ? '开始自证' : '核验论据包'}
          </button>
          {!story && <>
            <label className="btn review-file">导入 JSON
              <input type="file" accept=".json,application/json" data-testid="review-file" onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importJson(file);
              }} />
            </label>
            {draft.text && <button type="button" className="btn btn-ghost" onClick={() => edit('')}>清空输入和报告</button>}
          </>}
          {draft.text && !corpus && !resources.corpusError && <span role="status">正在读取语料…</span>}
        </div>
        {error && <div className="error-text" role="alert" data-testid={prefix + '-run-error'}>{error}</div>}
      </div>
      <div className="toolbar no-print snapshot-actions">
        {draft.report && <button type="button" className="btn btn-ghost" data-testid="snapshot-export"
          onClick={() => setSnapshot('export')}>保存本次快照</button>}
        <button type="button" className="text-action" disabled={loading} data-testid="snapshot-replay"
          onClick={() => setSnapshot('replay')}>复算已有快照</button>
      </div>
      {snapshot && <Suspense fallback={<div role="status">正在载入快照工具…</div>}>
        <SnapshotPanel mode={snapshot} draft={draft} close={() => setSnapshot(undefined)}
          clearOldReport={() => { begin(); change({ text: draft.text }); }} />
      </Suspense>}
      {snapshot !== 'replay' && <SelfCheckReportView report={draft.report ?? null} loading={loading} testIdPrefix={prefix + '-report'} />}
    </section>
  );
}
