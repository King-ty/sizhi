import type { ModelSpec } from '../lib/bridge/types.ts';
import { resolveReportArticle, type LockedReportArticle } from '../lib/collide/report-sources.ts';
import { getWebCorpusResolver } from './corpus-loader.ts';

/** Cancellation only stops this reader. The shared corpus may still be needed by a different page. */
export function articleForReport(spec: ModelSpec, commit: string, signal: AbortSignal): Promise<LockedReportArticle> {
  return new Promise(resolve => {
    const settle = (result: LockedReportArticle) => {
      signal.removeEventListener('abort', cancel);
      clearTimeout(timeout);
      resolve(result);
    };
    const cancel = () => settle({ status: 'unavailable', reason: '本次分析在原文核验完成前取消。' });
    const timeout = setTimeout(() => settle({ status: 'unavailable', reason: '读取原文超时，请重新加载后再试。' }), 8_000);
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    getWebCorpusResolver()
      .then(resolver => resolveReportArticle(spec, resolver, commit))
      .then(settle, () => settle({ status: 'unavailable', reason: '锁定语料索引未能加载。' }));
  });
}
