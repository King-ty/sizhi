import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { packReport, unpackReport } from '../lib/selfcheck/report-codec.ts';
import type { SelfCheckReport } from '../lib/selfcheck/types.ts';
import { preferenceFile } from './node-network.ts';

const valid = /^[a-f0-9]{32}$/;
export function reportFiles(root = path.join(path.dirname(preferenceFile()), 'reports-v1')) {
  function file(id: string) {
    if (!valid.test(id)) throw new Error('报告编号无效。');
    return path.join(root, id + '.json');
  }
  function directory() {
    const stat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077)))) {
      throw new Error('报告目录不可用，请检查权限。');
    }
    return !!stat;
  }
  function exists(id: string) {
    const target = file(id);
    if (!directory()) return false;
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    return !!stat && stat.isFile() && stat.nlink === 1;
  }
  return {
    exists,
    put(id: string, report: SelfCheckReport) {
      const target = file(id);
      if (!directory()) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      directory();
      const temp = path.join(root, randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, JSON.stringify(packReport(report)), { mode: 0o600, flag: 'wx' });
        fs.linkSync(temp, target);
      } finally { fs.rmSync(temp, { force: true }); }
    },
    get(id: string) {
      if (!exists(id)) throw new Error('报告不存在或已清理。');
      return unpackReport(JSON.parse(fs.readFileSync(file(id), 'utf8')));
    },
    list() {
      if (!directory()) return [];
      return fs.readdirSync(root).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
        .filter(id => valid.test(id) && exists(id)).map(id => ({ id, modified: fs.statSync(file(id)).mtimeMs }))
        .sort((a, b) => b.modified - a.modified);
    },
    remove(id: string) {
      if (!exists(id)) throw new Error('报告不存在或已清理。');
      fs.unlinkSync(file(id));
    },
  };
}
