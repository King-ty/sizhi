import { useState } from 'react';
import { packReport, reportChunks } from '../../lib/selfcheck/report-codec.ts';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import { downloadBlob } from './ReportPage.tsx';

function fullReport(report: SelfCheckReport) {
  const pieces = reportChunks(report);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      let chunk = '';
      while (chunk.length < 65536) {
        const next = pieces.next();
        if (next.done) {
          if (chunk) controller.enqueue(encoder.encode(chunk));
          controller.close();
          return;
        }
        chunk += next.value;
      }
      controller.enqueue(encoder.encode(chunk));
    },
  });
}

export function ReportDownloads({ report, prefix }: { report: SelfCheckReport; prefix: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(kind: 'json' | 'gz' | 'compact') {
    setBusy(true);
    setError('');
    try {
      if (kind === 'compact') {
        downloadBlob('sizhi-selfcheck-compact.json', new Blob([JSON.stringify(packReport(report))], { type: 'application/json' }));
      } else {
        const stream = fullReport(report);
        const gzip = kind === 'gz';
        const body = gzip ? stream.pipeThrough(new CompressionStream('gzip')) : stream;
        const blob = await new Response(body, { headers: { 'Content-Type': gzip ? 'application/gzip' : 'application/json' } }).blob();
        downloadBlob(gzip ? 'sizhi-selfcheck-report.json.gz' : 'sizhi-selfcheck-report.json', blob);
      }
    } catch {
      setError('导出失败，已保留报告。请检查浏览器下载设置或选择其他格式。');
    } finally { setBusy(false); }
  }
  return <div className="toolbar no-print">
    <button type="button" className="btn-small" disabled={busy} data-testid={prefix + '-dl-json'}
      onClick={() => void save('json')}>下载完整 JSON</button>
    {typeof CompressionStream === 'function' && <button type="button" className="btn-small" disabled={busy}
      data-testid={prefix + '-dl-gzip'} onClick={() => void save('gz')}>完整 JSON.gz</button>}
    {report.keyFacts.dependence?.proofBatch && <button type="button" className="btn-small" disabled={busy}
      data-testid={prefix + '-dl-compact'} onClick={() => void save('compact')}>去重 JSON</button>}
    {error && <span role="alert" className="error-text">{error}</span>}
  </div>;
}
