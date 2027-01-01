import { lazy, Suspense, useState, useRef, useEffect } from 'react';
import type { ModelBridge } from '../../lib/bridge/types.ts';
import type { DemoStory } from '../../lib/selfcheck/story-types.ts';
import { transientReceipts, type ProofMode, type ProgressEvent } from '../../lib/selfcheck/proof-progress.ts';
import { pathSuffix } from '../../lib/bridge/argument-tree.ts';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import { SelfCheckFailure } from '../../lib/selfcheck/failure.ts';
import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { runSelfCheck } from '../../lib/selfcheck/engine.ts';
import { useRunGuard } from '../useRunGuard.ts';
import { makeWebLogicEvalFn } from '../wasm-loader.ts';
import type { useWebCorpus } from '../corpus-loader.ts';
import { SelfCheckReportView } from './SelfCheckReportView.tsx';

const receipts = transientReceipts();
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
  const batch = draft.report?.keyFacts.dependence?.proofBatch;
  const [proof, setProof] = useState(!!batch);
  const [proofMode, setProofMode] = useState<ProofMode>('batch');
  const [progress, setProgress] = useState<ProgressEvent>();
  const skip = useRef<(() => void) | undefined>(undefined);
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

  const run = async (resume?: string) => {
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
    setProgress(undefined);
    setLoading(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const report = await runSelfCheck(parsed, {
        bridge, logicEval: makeWebLogicEvalFn(), corpus, corpusResolver: resolver,
        dependenceProof: proof ? {
          signal: controller.signal, mode: resume ? 'all' : proofMode, receipts, resume,
          progress(event, skipCurrent) {
            if (!active() || controller.signal.aborted) return;
            skip.current = event.phase === 'finished' ? undefined : skipCurrent;
            setProgress(event);
          },
          host: async () => {
            const [{ webProofHost }, { webResources }] = await Promise.all([
              import('../proof-host.ts'), import('../versioned-resources.ts'),
            ]);
            return webProofHost(webResources());
          },
        } : undefined,
      });
      if (active()) change({ text: draft.text, report });
    } catch (e) {
      if (active()) setError(e instanceof SelfCheckFailure
        ? `${e.stage === 'input' ? '输入有误' : '运行异常'} · ${e.message} 已完成 ${e.completedChecks.length} 项检查，本次没有核验结论。`
        : '运行异常，本次没有核验结论。');
    } finally {
      if (active()) { setLoading(false); setProgress(undefined); skip.current = undefined; pending.current = null; }
    }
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
        <details className="small" data-testid={prefix + '-shared-help'}>
          <summary>多个论据怎样引用同一个事实？</summary>
          <p>在 variables 中给它一个唯一 ID，填写确定值或区间和相应原话。用 ref 在各个参数位置引用。仅仅数字相同的两笔款要分开填写。</p>
          <pre>{JSON.stringify({ variables: [{ id: 'fee', unit: 'fen', value: 20000,
            evidence: [{ materialId: 'm', excerpt: '记录中金额为200元。' }] }], args: [{ ref: 'fee' }] }, null, 2)}</pre>
        </details>
        <details className="small" data-testid={prefix + '-interval-help'}>
          <summary>金额只知道范围时怎样填写</summary>
          <p>在一个整数参数处填入明确的上下界和模型单位。例中 180 至 190 元按分输入。引用完整区间原话，不能把两个独立金额拼成范围。大于用 gt，小于用 lt，含边界用 gte 或 lte。只给出一端时请省略另一端。</p>
          <pre>{JSON.stringify({ interval: { unit: 'fen', gte: 18000, lte: 19000 } }, null, 2)}</pre>
          <p>只有经过证明的端点法或完整分段才能确认跨多个整数的统一结果。结果不同或证明不适用时，请看报告中的具体原因。</p>
        </details>
        <details className="small" data-testid={prefix + '-period-help'}>
          <summary>证据怎么写自然日或工作日</summary>
          <p>仅当模型要求“同口径天数”或“同口径日序”时，在对应证据里加 period。自然日用 day，工作日用 workday。同次混用两种口径时，每项 period 填写 periodId，同一期限共用标识和口径。把下例中的实际记录和规则分别放入 caseMaterials。提交前核实该规则确实适用。</p>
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
        {proof && <div className="proof-batch" data-testid={prefix + '-batch'}>
          <label className="small">证明范围
            <select disabled={loading} data-testid={prefix + '-proof-mode'} value={proofMode}
              onChange={e => setProofMode(e.target.value === 'all' ? 'all' : 'batch')}>
              <option value="batch">首批最多 32 个命题</option>
              <option value="all">尝试全部适用命题</option>
            </select>
          </label>
          <p className="small muted">每个单项或联合命题各算一次。下载与准备不计次数，遇到耗时较长的命题可以跳过或停止。</p>
          {loading && progress && <div data-testid={prefix + '-proof-progress'}>
            <div role="status" className="small">
              <strong>主核验已通过</strong> · 已处理 {progress.completed} / {progress.scheduled} 个已列命题，本轮已尝试 {progress.attempted} 个
              <progress value={progress.completed} max={progress.scheduled} aria-label="已列命题进度" />
              {progress.phase === 'checking' ? '内核证明中' : progress.phase === 'preparing' ? '准备证明资源' : '已处理'} ·
              {progress.task.kind === 'joint' ? '联合检查' : '单项检查'} {progress.task.refs.map(ref =>
                ref.claimId + '.args[' + ref.argIndex + ']' + pathSuffix(ref.path)).join('、')}
            </div>
            <div className="toolbar">
              <button className="btn btn-ghost" type="button" data-testid={prefix + '-proof-skip'}
                disabled={progress.phase === 'finished'} onClick={() => skip.current?.()}>跳过当前项</button>
              <button className="btn btn-ghost" type="button" data-testid={prefix + '-proof-stop'}
                onClick={() => pending.current?.abort()}>停止并保留结果</button>
            </div>
          </div>}
          {!loading && batch && <div className="small" data-testid={prefix + '-proof-tally'}>
            <strong>{batch.status === 'stopped' ? '已停止' : batch.status === 'invalid-resume' ? '无法续跑'
              : batch.status === 'partial' ? '仍有未完成项' : '已完成本轮检查'}</strong>
            <p>本轮已尝试 {batch.attempted} 个，复用 {batch.reused} 个。已证明 {batch.counts.proved} 个，
              未证出 {batch.counts.unproved} 个，待尝试 {batch.counts.pending} 个。</p>
            {batch.items.some(t => t.kind === 'joint' && t.status === 'pending') &&
              <p className="warn-text">联合命题尚未尝试。各单项通过也不能同时省略。</p>}
            {batch.items.some(t => !['proved', 'unproved', 'pending'].includes(t.status)) &&
              <p>跳过 {batch.counts.skipped} 个，停止 {batch.counts.stopped} 个，故障 {batch.counts.fault} 个，
                不支持 {batch.counts.unsupported} 个，超出范围 {batch.counts.limit} 个。详见下方参数清单。</p>}
            {batch.issue && <p className="warn-text">{batch.issue}</p>}
            {batch.continuation && <button type="button" className="btn btn-ghost" data-testid={prefix + '-proof-resume'}
              onClick={() => void run(batch.continuation)}>继续全部剩余项</button>}
          </div>}
        </div>}
        <div className="toolbar review-actions">
          <button type="button" className="btn-primary btn" data-testid={prefix + '-run-btn'} disabled={loading || !bridge || !corpus || !resolver || !draft.text.trim()} onClick={() => void run()}>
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
