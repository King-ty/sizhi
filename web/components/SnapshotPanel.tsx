import { useEffect, useRef, useState } from 'react';
import { maxJsonBytes } from '../../lib/snapshot/format.ts';
import { snapshotName, fileSize, checkSize, receiptBytes } from '../../lib/snapshot/names.ts';
import { prepareSnapshot, readLocalSnapshot, replayLocalSnapshot } from '../snapshot-client.ts';
import { saveBytes } from '../save-snapshot.ts';
import type { ReviewDraft } from './ManualSelfCheck.tsx';
import { SelfCheckReportView } from './SelfCheckReportView.tsx';
import { CopyValue } from './CopyValue.tsx';

type Result = Awaited<ReturnType<typeof replayLocalSnapshot>>;
interface Prepared { filename: string; hash: string; bytes: Uint8Array }
interface Props {
  mode: 'export' | 'replay';
  draft: ReviewDraft;
  close: () => void;
  clearOldReport: () => void;
}

function Comparison({ result }: { result: Result }) {
  const current = 'current' in result ? result.current : undefined;
  return <article data-testid="snapshot-comparison">
    <h3>原环境复算一致</h3>
    <p className="small">程序 {result.applicationVersion} · 语料 {result.upstreamCommit.slice(0, 12)} · {result.assets} 份运行资源</p>
    <p>已核对原输入、完整报告、报告指纹、关键前提、检查明细和版本。复算一致也可能重现一份打回报告。</p>
    {current && <div className={current.matching ? 'preset-panel' : 'warn-banner'} data-testid="snapshot-current">
      <strong>当前版本复核 · {current.matching ? '报告一致' : '报告有差异'}</strong>
      <p>程序 {current.applicationVersion} · 语料 {current.upstreamCommit.slice(0, 12)}</p>
      {current.environmentChanged.length > 0 && <p>运行环境差异　{current.environmentChanged.join('、')}</p>}
      {current.changed.length > 0 && <p>差异字段　{current.changed.join('、')}</p>}
      <details><summary>查看当前版本报告</summary>
        <SelfCheckReportView report={current.report} testIdPrefix="snapshot-current-report" />
      </details>
    </div>}
    <SelfCheckReportView report={result.report} testIdPrefix="snapshot-original-report" />
  </article>;
}

export default function SnapshotPanel({ mode, draft, close, clearOldReport }: Props) {
  const writing = mode === 'export';
  const modal = useRef<HTMLDialogElement>(null);
  const abort = useRef<AbortController | null>(null);
  const password = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const [full, setFull] = useState(false);
  const [encrypt, setEncrypt] = useState(true);
  const [filename, setFilename] = useState('sizhi-review');
  const [output, setOutput] = useState<Prepared>();
  const [file, setFile] = useState<File | null>(null);
  const [original, setOriginal] = useState<File | null>(null);
  const [receipt, setReceipt] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [current, setCurrent] = useState(false);
  const [unlock, setUnlock] = useState(false);
  const [result, setResult] = useState<Result>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    return () => { dialog?.close(); abort.current?.abort(); };
  }, []);

  function clearPassword() {
    if (password.current) password.current.value = '';
    if (repeat.current) repeat.current.value = '';
  }

  function invalidate() {
    abort.current?.abort();
    clearPassword();
    setWorking(false);
    setUnlock(false);
    setResult(undefined);
    setOutput(undefined);
    setError('');
    setNotice('');
  }

  async function run() {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const signal = controller.signal;
    setError('');
    setNotice('');
    setWorking(true);
    setResult(undefined);
    setOutput(undefined);
    try {
      if (writing && draft.report) {
        const name = snapshotName(filename, encrypt);
        const pass = encrypt ? password.current?.value : undefined;
        if (encrypt && (!pass?.trim() || pass !== repeat.current?.value)) throw new Error('请输入两次相同的非空密码。');
        clearPassword();
        const prepared = await prepareSnapshot(draft.text, draft.report, full, pass, signal);
        if (!signal.aborted) {
          setOutput({ ...prepared, filename: name });
          setNotice('已准备，尚未写入。请分别保存快照与摘要。');
        }
      } else if (!writing) {
        clearOldReport();
        if (!file) throw new Error('请选择快照文件。');
        checkSize(file.size);
        if (receiptFile && receiptFile.size > 256) throw new Error('请选择单独保存的小型 SHA-256 摘要文件。');
        const hash = receiptFile ? await receiptFile.text() : receipt;
        const pass = password.current?.value;
        clearPassword();
        const loaded = await readLocalSnapshot(file, hash, pass, signal);
        if (signal.aborted) return;
        if ('needsPassword' in loaded) {
          setUnlock(true);
          setNotice('外部文件摘要已核对。请输入本地解密密码。');
          return;
        }
        if (original && original.size > maxJsonBytes) throw new Error('原论据包超过 32 MiB。');
        const checked = await replayLocalSnapshot(loaded.files, original, current, signal);
        if (!signal.aborted) { setResult(checked); setUnlock(false); }
      }
    } catch (e) {
      clearPassword();
      if (!signal.aborted) setError(e instanceof Error ? e.message : '快照操作未完成。');
    } finally { if (!signal.aborted) setWorking(false); }
  }

  async function save(receiptOnly: boolean) {
    if (!output) return;
    setError('');
    try {
      const message = await saveBytes(output.filename + (receiptOnly ? '.sha256' : ''),
        receiptOnly ? receiptBytes(output.hash) : output.bytes);
      setNotice(message + '。请将文件和摘要分开保管。');
    } catch (e) { setError(e instanceof DOMException && e.name === 'AbortError' ? '已取消保存。' : '未能保存，请核对浏览器权限或存储位置。'); }
  }

  return <dialog ref={modal} className="component-dialog snapshot-dialog" aria-labelledby="snapshot-heading"
    data-testid="snapshot-panel" onCancel={event => { event.preventDefault(); invalidate(); close(); }}>
    <div className="row-between">
      <h2 id="snapshot-heading">{writing ? '保存本次核验' : '复算已有快照'}</h2>
      <button type="button" className="btn-small" onClick={() => { invalidate(); close(); }}>关闭</button>
    </div>
    {writing ? <fieldset disabled={working}>
      <label><input type="checkbox" data-testid="snapshot-full" checked={full}
        onChange={e => { invalidate(); setFull(e.target.checked); }} /> 加入原始论据包、卷宗和完整报告</label>
      {draft.report?.keyFacts.dependence?.proofBatch && <p className="small" data-testid="snapshot-proof-scope">
        快照会复算主核验与常规消元，核对主核验摘要。可选证明进度及续跑凭据不会写入快照。
      </p>}
      <p className="small muted">默认只含运行环境、实际用到的资源与摘要，需要原输入复算。资源名称和摘要仍可能透露使用线索。</p>
      <label>文件名<input type="text" value={filename} autoComplete="off" onChange={e => { setOutput(undefined); setFilename(e.target.value); }} /></label>
      <label><input type="checkbox" data-testid="snapshot-encrypt" checked={encrypt}
        onChange={e => { invalidate(); setEncrypt(e.target.checked); }} /> 整包密码加密（age）</label>
      {encrypt ? <p className="small muted">密码只在这台设备上使用，丢失无法恢复。</p>
        : <div className="warn-banner">明文 ZIP 可由文件持有人直接阅读。请确认文件范围和保存位置。</div>}
    </fieldset> : <fieldset disabled={working}>
      <label>快照文件<input type="file" accept=".zip,.age" data-testid="snapshot-file"
        onChange={e => { invalidate(); setFile(e.target.files?.[0] ?? null); }} /></label>
      <label>另存的 SHA-256 文件<input type="file" accept=".sha256,.txt" data-testid="snapshot-receipt"
        onChange={e => { invalidate(); setReceiptFile(e.target.files?.[0] ?? null); }} /></label>
      {!receiptFile && <label>或粘贴独立保存的文件摘要<input type="text" value={receipt} autoComplete="off" spellCheck={false}
        data-testid="snapshot-sha" onChange={e => { invalidate(); setReceipt(e.target.value); }} /></label>}
      <label>原始论据包（环境快照需要）<input type="file" accept=".json" data-testid="snapshot-input"
        onChange={e => { invalidate(); setOriginal(e.target.files?.[0] ?? null); }} /></label>
      <label><input type="checkbox" data-testid="snapshot-compare" checked={current}
        onChange={e => { invalidate(); setCurrent(e.target.checked); }} /> 另用当前版本复核差异</label>
      <p className="small muted">默认只用快照内的原版本资源断网复算。另选当前版本时可能按需获取当前资源。</p>
    </fieldset>}
    {((writing && encrypt && !output) || unlock) && <fieldset disabled={working}>
      <label>本机密码<input type="password" ref={password} data-testid="snapshot-password" autoComplete="new-password" /></label>
      {writing && <label>再次输入密码<input type="password" ref={repeat} data-testid="snapshot-repeat" autoComplete="new-password" /></label>}
    </fieldset>}
    <div className="toolbar no-print">
      {!output && <button type="button" className="btn btn-primary" data-testid="snapshot-start" disabled={working}
        onClick={() => void run()}>{working ? '校验中…' : writing ? '核对并准备快照' : unlock ? '解密并复算' : '校验并复算'}</button>}
      {working && <button type="button" className="btn-small" data-testid="snapshot-cancel"
        onClick={() => { invalidate(); setNotice('已取消，没有生成本次结果。'); }}>取消</button>}
      {output && <button type="button" className="btn-small" onClick={invalidate}>重新准备</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error-text" role="alert" data-testid="snapshot-error">{error}</p>}
    {output && <section data-testid="snapshot-prepared">
      <p><strong>{output.filename}</strong> · {fileSize(output.bytes.length)}</p>
      <div className="toolbar">
        <button type="button" className="btn btn-primary" data-testid="snapshot-download" onClick={() => void save(false)}>保存快照</button>
        <button type="button" className="btn-small" data-testid="snapshot-save-sha" onClick={() => void save(true)}>另存摘要</button>
      </div>
      <p>文件 SHA-256</p><code data-testid="snapshot-file-hash">{output.hash}</code>
      <CopyValue value={output.hash} label="文件摘要" />
    </section>}
    {result && <Comparison result={result} />}
  </dialog>;
}
