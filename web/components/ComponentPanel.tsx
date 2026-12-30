import { useEffect, useRef, useState } from 'react';
import { engineChoice, extensionTitles } from '../../lib/resources/extensions.ts';
import type { Extension } from '../../lib/resources/manifest.ts';
import type { SearchEngineKind } from '../../lib/search/types.ts';
import { localHost } from '../local-host.ts';
import { componentList, manageComponent, chooseEngine, type ComponentAction, type ComponentStatus } from '../web-components.ts';

const states = { missing: '未安装', installed: '已安装', bundled: '发行包内置', incompatible: '版本不符或损坏' };
const details = { sqlite: '全文检索与相关性排序', proof: '核对形式化命题', z3: '生成候选反例' };

export default function ComponentPanel({ close }: { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<ComponentStatus[]>([]);
  const [pref, setPref] = useState<SearchEngineKind>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [ask, setAsk] = useState(false);
  const [error, setError] = useState('');

  const refresh = async () => {
    const state = await componentList();
    setRows(state.components);
    setPref(state.defaultEngine);
  };
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : '组件操作失败，请重试。'); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    void perform(refresh);
    return () => { dialog?.close(); };
  }, []);

  const setDefault = async (value: SearchEngineKind) => {
    await chooseEngine(value);
    setAsk(false);
    setPref(value);
    setMessage('已保存检索偏好。单次指定的引擎优先。');
  };
  const run = (id: Extension, action: ComponentAction, file?: File) => {
    if (action === 'remove' && !window.confirm('移除独立安装的' + extensionTitles[id] + '组件？偏好和发行包内置内容会保留。')) return;
    void perform(async () => {
      setAsk(false);
      const { deferred } = await manageComponent(id, action, file);
      await refresh();
      if (deferred) {
        setMessage('有文件仍在使用或无法确认占用情况，已保留。请关闭其他页面后刷新，再检查组件状态。');
        return;
      }
      setMessage(extensionTitles[id] + (action === 'remove' ? ' 的独立组件已移除。' : ' 已完成安装和校验。'));
      if (id === 'sqlite' && action !== 'remove' && pref !== 'sqlite-fts5') setAsk(true);
    });
  };

  return <dialog className="component-dialog" ref={modal} aria-labelledby="components-heading" data-testid="component-panel"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="row-between">
      <h2 id="components-heading">可选组件</h2>
      <button type="button" className="btn-small" onClick={close} disabled={busy}>关闭</button>
    </div>
    <p className="small muted">{localHost ? '当前管理本机司直，与命令行和本地 Agent 共用。' : '仅管理当前站点的浏览器缓存。清除站点数据可能需要重新安装。'}
      运行现有 Lean 模型无需这些组件。</p>
    {rows.map(item => <section className="component-item" key={item.id} data-testid={`component-${item.id}`}>
      <div className="row-between">
        <strong>{extensionTitles[item.id]}</strong>
        <span className="tag">{item.available ? states[item.state] : '本版未提供'}</span>
      </div>
      <p className="small muted">{details[item.id]}{item.targetVersion && ` · 适用版本 ${item.targetVersion} · 语料 ${item.targetUpstream?.slice(0, 10)}`}</p>
      {item.available && <div className="toolbar">
        {!item.bundled || item.installed || item.broken ? <>
          <button type="button" className="btn-small" disabled={busy}
            onClick={() => run(item.id, item.installed || item.broken ? 'update' : 'install')}>
            {item.installed || item.broken ? '检查并更新' : '安装'}</button>
          <label className="btn-small local-file">导入离线包
            <input type="file" accept=".gz,.tgz" disabled={busy} aria-label={'导入' + extensionTitles[item.id]} onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) run(item.id, 'import', file);
            }} />
          </label>
          {(item.installed || item.broken) && <button type="button" className="text-action" disabled={busy}
            onClick={() => run(item.id, 'remove')}>卸载</button>}
        </> : <span className="small">内置文件随程序更新。</span>}
      </div>}
    </section>)}
    {pref && <section className="component-item">
      <label className="component-preference">默认检索引擎
        <select value={pref} data-testid="component-engine" disabled={busy}
          onChange={e => void perform(() => setDefault(e.target.value as SearchEngineKind))}>
          <option value="scan">Scan</option><option value="sqlite-fts5">SQLite FTS5</option>
        </select>
      </label>
      <p className="small muted">{engineChoice} 偏好的索引不可用时会提示并回到同版 Scan。</p>
      {ask && <div className="toolbar" data-testid="component-ask">
        <strong>将 SQLite 设为默认检索引擎？</strong>
        <button type="button" className="btn-small" onClick={() => setAsk(false)}>保留当前设置</button>
        <button type="button" className="btn-small" onClick={() => void perform(() => setDefault('sqlite-fts5'))}>设为默认</button>
      </div>}
    </section>}
    <div role="status" className="small">{busy ? '正在校验，请稍候…' : message}</div>
    {error && <p role="alert" className="error-text">{error}</p>}
  </dialog>;
}
