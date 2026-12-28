import { useEffect, useRef, useState } from 'react';
import { referenceLabel, type Reference, type ReferenceGraph } from '../../lib/logic-builder/references.ts';

export interface ScopePrompt {
  graph: ReferenceGraph<{ id: string }>;
  uses: Reference[];
  preferred?: number;
  confirm: (use?: Reference) => void;
  cancel: () => void;
}

export function ReferenceDialog({ graph, uses, preferred, confirm, cancel }: ScopePrompt) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(preferred ?? 0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { el.close(); };
  }, []);
  return <dialog className="scope-dialog" ref={dialog} onCancel={cancel} aria-label="共享条件的修改范围">
    <h3>此条件被 {uses.length} 处引用</h3>
    <p>修改 <code>{uses[0].nodeId}</code> 会影响下列位置。仅修改一处时会复制必要的节点，其他位置继续引用原条件。</p>
    <label>引用位置
      <select aria-label="引用位置" data-testid="reference-use" size={Math.min(5, uses.length)}
        value={selected} onChange={e => setSelected(Number(e.target.value))}>
        {uses.map((use, i) => <option key={i} value={i}>{referenceLabel(graph, use)}</option>)}
      </select>
    </label>
    <p className="small">当前选择　{referenceLabel(graph, uses[selected])}</p>
    <div className="toolbar">
      <button type="button" className="btn" data-testid="reference-cancel" onClick={cancel}>取消</button>
      <button type="button" className="btn" data-testid="reference-all" onClick={() => confirm()}>全部修改</button>
      <button type="button" className="btn-primary" data-testid="reference-local" onClick={() => confirm(uses[selected])}>仅修改当前引用</button>
    </div>
  </dialog>;
}
