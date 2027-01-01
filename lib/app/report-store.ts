import { reportReader, type ReportQuery } from '../selfcheck/report-reader.ts';
import type { SelfCheckReport } from '../selfcheck/types.ts';

interface Files {
  put(id: string, report: SelfCheckReport): void;
  get(id: string): SelfCheckReport;
  exists(id: string): boolean;
}

// Each client owns its own set of handles, even when the file directory is shared.
export function createReportStore(limit = 4, files?: Files, allowFiles = () => true) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('报告缓存数量须为正整数。');
  const readers = new Map<string, ReturnType<typeof reportReader>>();
  const saved = new Map<string, string | undefined>();
  function touch(id: string, reader: ReturnType<typeof reportReader>) {
    readers.delete(id);
    readers.set(id, reader);
    if (readers.size > limit) readers.delete(readers.keys().next().value!);
  }
  return {
    remember(report: SelfCheckReport, resume?: string) {
      const reader = reportReader(report);
      const id = reader.summary.reportId;
      const disk = files && allowFiles() ? files : undefined;
      disk?.put(id, report);
      if (resume && report.keyFacts.dependence?.proofBatch?.status !== 'invalid-resume') {
        for (const [key, prior] of readers) {
          if (prior.summary.proofBatch?.continuation === resume) readers.delete(key);
        }
        for (const [key, token] of saved) if (token === resume) saved.delete(key);
      }
      if (disk) saved.set(id, reader.summary.proofBatch?.continuation);
      touch(id, reader);
      return reader.summary;
    },
    read(id: string, query: ReportQuery) {
      const disk = files && saved.has(id) && allowFiles() ? files : undefined;
      if (disk && !disk.exists(id)) {
        saved.delete(id);
        readers.delete(id);
      }
      const reader = readers.get(id) ?? (disk && saved.has(id) ? reportReader(disk.get(id), id) : undefined);
      if (!reader) throw new Error('报告已失效或不属于本会话，请使用最新报告 ID。');
      const result = reader.read(query);
      touch(id, reader);
      return result;
    },
    clear() { readers.clear(); saved.clear(); },
  };
}
