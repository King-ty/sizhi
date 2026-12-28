import { useWebCorpus } from '../corpus-loader.ts';
import { getWebWasmBridge } from '../wasm-loader.ts';
import { ManualSelfCheck } from './ManualSelfCheck.tsx';
import type { TaskProps } from '../TaskView.tsx';

export default function ReviewPage({ review }: TaskProps) {
  const resources = useWebCorpus(Boolean(review?.draft.text.trim()));
  if (!review) throw new Error('缺少审阅工作区。');
  return <>
    {resources.corpusError && <p role="alert" className="warn-banner">
      锁定语料暂不可用，尚未完成核验。
      <button type="button" className="btn" onClick={resources.retryCorpus}>重新读取语料</button>
    </p>}
    <ManualSelfCheck bridge={getWebWasmBridge()} resources={resources} {...review} />
  </>;
}
