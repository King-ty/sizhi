import { z } from 'zod';
import { reportCategories, reportViews } from '../lib/selfcheck/report-reader.ts';
import { createReportStore } from '../lib/app/report-store.ts';
import { sessionPreferences, type Preferences } from '../adapters/node-network.ts';
import { reportFiles } from '../adapters/node-report-files.ts';

export const readReportSchema = z.strictObject({
  reportId: z.string().regex(/^[a-f0-9]{32}$/).describe('本次 MCP 会话内的报告 ID，不能用 reportHash 替代。'),
  view: z.enum(reportViews).describe('summary 摘要，items 分页，detail 单项与证据，proof 完整命题，full 完整原格式，compact 无损去重。'),
  category: z.enum(reportCategories).optional(),
  status: z.string().min(1).max(40).optional().describe('只给状态时从全部记录筛选，如 unproved、pending、fault。'),
  start: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  itemId: z.string().regex(/^[a-z][1-9]\d*$/).optional().describe('清单中的 id，可直接定位单项。'),
});

/** Created once per actual client session. Retain only results, never requests. */
export function reportSession(prefs?: Preferences) {
  const current = sessionPreferences();
  const limit = (prefs ?? current())?.reportLimit;
  const store = createReportStore(limit, reportFiles(), () => current()?.saveReports === true);
  return {
    ...store,
    read(input: z.infer<typeof readReportSchema>) {
      const { reportId, view, itemId, category, status, start, limit } = input;
      if ((view === 'detail' || view === 'proof') !== !!itemId) throw new Error('仅 detail 和 proof 需要 itemId。');
      if (view !== 'items' && [category, status, start, limit].some(v => v !== undefined)) throw new Error('仅 items 可使用分页和筛选。');
      return store.read(reportId, input);
    },
  };
}
