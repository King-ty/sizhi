// Loaded only by the disposable CLI and stdio benchmark subprocesses.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.SIZHI_PROBE_DIR;
if (!dir) throw new Error('缺少隔离目录。');
const start = process.memoryUsage().rss;
process.once('exit', () => {
  global.gc?.();
  const { rss, heapUsed, external } = process.memoryUsage();
  fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify({
    peak: process.resourceUsage().maxRSS * 1024, rss, retained: heapUsed + external, start,
  }), { flag: 'wx' });
});
