import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { readPreferences } from '../adapters/node-network.ts';
import { reportFiles } from '../adapters/node-report-files.ts';
import { reportReader } from '../lib/selfcheck/report-reader.ts';
import { unpackReport } from '../lib/selfcheck/report-codec.ts';
import { readReportSchema } from './report-session.ts';

export function runReportCli(args: string[]) {
  const { positionals: [action, id, ...extra], values: v } = parseArgs({ args, allowPositionals: true, options: {
    file: { type: 'string' }, status: { type: 'string' }, category: { type: 'string' }, item: { type: 'string' },
    start: { type: 'string' }, limit: { type: 'string' }, full: { type: 'boolean' }, summary: { type: 'boolean' },
    'dry-run': { type: 'boolean' }, yes: { type: 'boolean' },
  } });
  const store = reportFiles();
  const usage = '用法 sizhi report list | show <id> 或 show --file <路径> [--full|--summary|--item 编号|--status 状态] | delete <id> --yes | clean --dry-run 或 --yes';
  function print(value: unknown) { process.stdout.write(JSON.stringify(value) + '\n'); return 0; }
  if (extra.length) throw new Error(usage);
  if (action === 'show') {
    if (!!id === !!v.file || v.yes || v['dry-run'] || [v.summary, v.full, v.item].filter(Boolean).length > 1) throw new Error(usage);
    if (id && readPreferences().saveReports !== true) throw new Error('未开启磁盘回查。可用 --file 读取自有文件。');
    const report = v.file ? unpackReport(JSON.parse(fs.readFileSync(v.file, 'utf8'))) : store.get(id);
    const r = reportReader(report, id);
    const filtered = [v.status, v.category, v.start, v.limit].some(x => x !== undefined);
    if (filtered && (v.full || v.summary || v.item)) throw new Error(usage);
    const query = readReportSchema.parse({ reportId: r.summary.reportId, view: v.full ? 'full' : v.item ? 'detail' : filtered ? 'items' : 'summary',
      status: v.status, category: v.category, itemId: v.item,
      start: v.start === undefined ? undefined : Number(v.start), limit: v.limit === undefined ? undefined : Number(v.limit) });
    const out = r.read(query);
    // File views have no live session handle. A proof receipt belongs to
    // the report itself and must survive export, including in summaries.
    if (v.file && !v.full) return print({ ...out, reportId: undefined, nextCall: null });
    return print(out);
  }
  if (Object.keys(v).some(key => !['dry-run', 'yes'].includes(key))) throw new Error(usage);
  if (action === 'list' && !id) return print(readPreferences().saveReports !== true ? [] : store.list());
  if ((action === 'clean' && !id) || (action === 'delete' && id)) {
    const selected = id ? [id] : store.list().map(row => row.id);
    if (v['dry-run']) return print({ wouldDelete: selected });
    if (!v.yes) throw new Error('删除需 --yes，预览用 --dry-run。');
    for (const key of selected) store.remove(key);
    return print({ deleted: selected.length });
  }
  throw new Error(usage);
}
