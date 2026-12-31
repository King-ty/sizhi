import { useState } from 'react';
import type { DraftEntry, DraftWorkspace } from '../draft-workspace.ts';
import type { DraftOrigin } from '../draft-db.ts';

const originLabels: Record<DraftOrigin, string> = {
  new: '新建', example: '模型示例', copy: '复制', import: '导入', legacy: '旧工作区', migration: '迁移',
};
const stateLabels: Record<DraftEntry['state'], string> = {
  saved: '已保存到本机', saving: '保存中…', deleting: '删除中…',
  failed: '未保存。浏览器存储不可用或已满，请导出 JSON 备份。',
  changed: '未保存。另一标签页已保存新版本。可以保留本页编辑为副本，或放弃本页编辑并加载新版本。',
  removed: '未保存。另一标签页已删除本稿。可将本页编辑另存为副本。',
};

interface Props {
  active: DraftEntry;
  entries: DraftEntry[];
  workspace: DraftWorkspace;
  reset: () => void;
  onNew: () => void;
}

export function DraftBar({ active, entries, workspace, reset, onNew }: Props) {
  const [confirm, setConfirm] = useState<DraftEntry | null>(null);
  const conflict = active.state === 'changed' || active.state === 'removed';
  const copy = () => { reset(); workspace.copy(); };
  const name = active.snapshot.rule.title || '未命名草案';
  const danger = conflict || active.state === 'failed';
  return <section className="panel draft-bar no-print" aria-label="本机草案工作区" data-testid="draft-bar">
    <div className="toolbar">
      <label>本机草案
        <select value={active.id} data-testid="draft-select" onChange={event => {
          setConfirm(null);
          reset();
          workspace.select(event.target.value);
        }}>
          {entries.map((item, index) => <option key={item.id} value={item.id}>
            {index + 1} · {item.snapshot.rule.title || '未命名草案'}{['changed', 'failed', 'removed'].includes(item.state) ? '（未保存）' : ''}
          </option>)}
        </select>
      </label>
      <button type="button" className="btn" data-testid="new-draft" onClick={onNew}>新建草案</button>
      <button type="button" className="btn" data-testid="copy-draft" onClick={copy}>复制草案</button>
      <button type="button" className="btn btn-ghost" data-testid="delete-draft" onClick={() => setConfirm(active)}
        disabled={conflict || active.state === 'saving' || active.state === 'deleting'}>删除</button>
    </div>
    <div className="small muted" data-testid="draft-meta">{originLabels[active.origin]} · 修订 {active.revision} · 在规则编辑器中可改标题。切换模型或生成示例会另建一份草案。</div>
    <div role="status" data-testid="save-status" data-state={active.state} className={danger ? 'error-text' : 'muted small'}>{stateLabels[active.state]}</div>
    {conflict && <div className="toolbar">
      <button type="button" className="btn-primary" data-testid="conflict-copy" onClick={copy}>另存副本</button>
      <button type="button" className="btn" data-testid="conflict-load" onClick={() => { reset(); void workspace.reload(active.id); }}>
        {active.state === 'removed' ? '放弃本地编辑并关闭' : '放弃本地编辑并加载新版本'}
      </button>
    </div>}
    {confirm === active && <div role="alert" className="toolbar">
      <span>确定删除「{name}」？这会移除浏览器内的这份草案。</span>
      <button type="button" className="btn" data-testid="confirm-delete" onClick={() => {
        setConfirm(null); reset(); void workspace.remove(active.id);
      }}>确认删除</button>
      <button type="button" className="btn" onClick={() => setConfirm(null)}>取消</button>
    </div>}
  </section>;
}
