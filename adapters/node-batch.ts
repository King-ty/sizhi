import fs from 'node:fs/promises';
import path from 'node:path';
import { selfCheckUseCase, type RuntimeDeps } from '../lib/app/usecases.ts';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { ModelInputError } from '../lib/bridge/schema-validate.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { accessFailure, withBatchItem } from './node-network.ts';

export function parseBundle(text: string) {
  try { return parseExactJson(text); }
  catch (error) {
    throw new SelfCheckFailure('input', 'request', [],
      error instanceof ModelInputError ? error : new Error('自证输入不是合法 JSON'));
  }
}

export function selfCheckError(error: unknown) {
  const pending = pendingDownload(error) ?? accessFailure();
  if (pending) return pending.toJSON();
  if (error instanceof SelfCheckFailure) return error.toJSON();
  return new SelfCheckFailure('prepare', 'runtime', [], error).toJSON();
}

export async function readBundle(file: string) {
  let text;
  try { text = await fs.readFile(file, 'utf8'); }
  catch { throw new SelfCheckFailure('input', 'file', [], new Error('无法读取这份论据包，请检查文件和访问权限。')); }
  return parseBundle(text);
}

/** Only immutable runtime resources are shared. Each item re-enters validation with new evidence and checks. */
export async function runSelfCheckBatch(files: readonly string[], load: () => Promise<RuntimeDeps>) {
  const totals = { pass: 0, rejected: 0, error: 0 };
  let exitCode = 0;
  const results = [];
  for (const [index, file] of files.entries()) {
    const source = path.basename(file);
    const item = await withBatchItem(async () => {
      try {
        const report = await selfCheckUseCase(load, await readBundle(file));
        return { index, source, status: report.overall, exitCode: report.overall === 'pass' ? 0 : 1, report };
      } catch (error) {
        return { index, source, status: 'error' as const, exitCode: 2, error: selfCheckError(error) };
      }
    });
    exitCode = Math.max(exitCode, item.exitCode);
    totals[item.status]++;
    results.push(item);
  }
  return { format: 'sizhi-selfcheck-batch' as const, version: 1 as const, results, totals, exitCode };
}

export function batchText(batch: Awaited<ReturnType<typeof runSelfCheckBatch>>) {
  return batch.results.map(item => {
    const title = `[${item.index + 1}/${batch.results.length}] ${JSON.stringify(item.source)} · ${item.status}`;
    return title + '\n' + (item.report?.textDiagnostic ?? JSON.stringify(item.error));
  }).join('\n\n');
}
