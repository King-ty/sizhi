import { parseExactJson } from '../../lib/bridge/model-arguments.ts';
import { useState } from 'react';
import { validateBuilderGraphDoc, type LogicBuilderGraph } from '../../lib/logic-builder/graph.ts';

const key = 'sizhi.logic.v1';
interface Props { graph: LogicBuilderGraph; restore: (graph: LogicBuilderGraph) => void }

export function GraphStorage({ graph, restore }: Props) {
  const [message, setMessage] = useState('');
  function act(action: 'save' | 'load' | 'clear') {
    try {
      const previous = localStorage.getItem(key);
      if (action === 'save') {
        const checked = validateBuilderGraphDoc(graph);
        if (!checked.ok) return setMessage(checked.error);
        if (previous && previous !== JSON.stringify(graph) && !window.confirm('用当前图替换已保存在此浏览器中的逻辑图？')) return;
        localStorage.setItem(key, JSON.stringify(graph));
        setMessage('逻辑图和参数已保存在此浏览器中。不会自动覆盖。');
      } else if (!previous) setMessage('此浏览器尚未保存逻辑图。');
      else if (action === 'load') {
        const checked = validateBuilderGraphDoc(parseExactJson(previous));
        if (!checked.ok) return setMessage(checked.error);
        if (!window.confirm('读取本机保存的逻辑图？当前未保存的修改将被替换。')) return;
        restore(checked.graph);
        setMessage('已读取本机保存的逻辑图。');
      } else if (window.confirm('删除此浏览器保存的逻辑图？当前画布将保留。')) {
        localStorage.removeItem(key);
        setMessage('已清除本机保存的逻辑图。');
      }
    } catch { setMessage('本机存储不可用或内容损坏，请使用画布 JSON 导入导出。'); }
  }
  return <details className="graph-storage no-print">
    <summary>保存和读取逻辑图</summary>
    <p className="small muted">本机保存一份图，包含输入参数和引用关系。仅在点击保存后写入。与他人共用设备时请留意隐私。</p>
    <div className="toolbar">
      <button type="button" className="btn" data-testid="builder-save" onClick={() => act('save')}>保存到本机</button>
      <button type="button" className="btn" data-testid="builder-restore" onClick={() => act('load')}>读取保存的图</button>
      <button type="button" className="btn" data-testid="builder-clear" onClick={() => act('clear')}>清除保存</button>
      <span className="small" role="status" data-testid="builder-storage-status">{message}</span>
    </div>
  </details>;
}
