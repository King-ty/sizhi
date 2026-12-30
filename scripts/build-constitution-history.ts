// Only during a build of the pinned upstream. No network and no modification
// to the submodule. The replay algorithm and version dates live upstream.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CorpusEntity } from './law-types.ts';
import type { Reconstruction } from '../lib/verify/types.ts';

type Source = { file: string; law_id: string; kind: string; edition: string; body_sha256: string };
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const setup = ['-I', '-B', '-X', 'utf8'];
function replay(dir: string) {
  const candidates = process.env.PYTHON ? [[process.env.PYTHON]] : [
    ['python3'], ['python3.14'], ['python3.13'], ['python3.12'], ['python3.11'], ['python3.10'], ['py', '-3'], ['python'],
  ];
  const python = candidates.find(([cmd, ...args]) => spawnSync(cmd, [...args, ...setup, '-c',
    'import sys; sys.exit(sys.version_info < (3, 10))'], { timeout: 5000, stdio: 'ignore' }).status === 0);
  if (!python) throw new Error('重建历史文本需要 Python 3.10 或更新版本，可用 PYTHON 指定解释器。');
  const script = join(dir, 'reconstruct.py');
  const program = [
    'import json, runpy, sys',
    'r = runpy.run_path(sys.argv[1])',
    'print(json.dumps([[r["DATES"][y], t] for y, t in r["editions"]().items()]))',
  ].join('\n');
  const [cmd, ...args] = python;
  const result = execFileSync(cmd, [...args, ...setup, '-c', program, script], { timeout: 60000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { editions: JSON.parse(result) as [number, string][], scriptSha256: sha(readFileSync(script)) };
}

export function buildConstitutionHistory(dir: string, rows: Source[], title: string): CorpusEntity[] {
  const changes = rows.filter(s => s.kind === 'amendment_decision');
  if (!changes.length) return [];
  const result: CorpusEntity[] = [];
  const ref = (s: Source) => ({ file: 'corpus/constitution-history/' + s.file, edition: s.edition, sha256: s.body_sha256 });
  for (const s of rows) {
    if (!/^[\w-]+\.txt$/.test(s.file) || !/^\d{4}-\d{2}-\d{2}$/.test(s.edition) || !title || s.law_id !== rows[0].law_id) {
      throw new Error('历史文本来源记录不完整');
    }
    const bytes = readFileSync(join(dir, s.file));
    if (sha(bytes) !== s.body_sha256) throw new Error('历史重建底本或修正材料摘要不符 ' + s.file);
    const text = bytes.toString('utf8');
    const heading = text.split(/\r?\n/, 1)[0].trim();
    // A decision with no independent title cannot be assigned a title by inference.
    if (s.kind === 'amendment_decision' && heading === title + '修正案') {
      const key = 'amendment-' + s.law_id + '-' + s.edition;
      result.push({ key, lawIds: [], titles: [heading], canonicalTitle: heading, edition: s.edition,
        pack: 'corpus-packs/' + key + '.json', files: [{ file: ref(s).file, text, sha256: s.body_sha256, amendment: true }] });
    }
  }
  const { editions, scriptSha256 } = replay(dir);
  const dates = new Set<string>();
  for (const [keyDate, text] of editions) {
    const date = String(keyDate).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    if (!text.trim() || dates.has(date) || !changes.some(s => s.edition === date)) throw new Error('历史重建版本或正文异常 ' + date);
    dates.add(date);
    const sorted = rows.slice().sort((a, b) => a.edition < b.edition ? -1 : a.edition > b.edition ? 1 : 0);
    // Prefer independently supplied consolidated editions when upstream adds one.
    if (sorted.some(s => s.kind === 'consolidated_edition' && s.edition === date)) continue;
    const base = sorted.filter(s => s.kind === 'consolidated_edition' && s.edition < date && !editions.some(
      ([d]) => String(d) === s.edition.replaceAll('-', ''))).at(-1);
    if (!base) throw new Error('缺少历史重建底本 ' + date);
    const applied = sorted.filter(s => s.kind === 'amendment_decision' && s.edition > base.edition && s.edition <= date);
    const reconstruction: Reconstruction = { base: ref(base), amendments: applied.map(ref), scriptSha256,
      independentEdition: 'not-checked' };
    const key = 'history-' + base.law_id + '-' + date;
    result.push({ key, lawIds: [base.law_id], canonicalTitle: title, titles: [title, title.replace(/^中华人民共和国/, '')],
      edition: date, pack: 'corpus-packs/' + key + '.json', files: [{
        file: 'derived/constitution-history/' + date + '.txt', text, sha256: sha(text), lawId: base.law_id, reconstruction,
      }] });
  }
  if (changes.some(c => !dates.has(c.edition) && !rows.some(s => s.kind === 'consolidated_edition' && s.edition === c.edition))) {
    throw new Error('历史重建输出缺少修正版本');
  }
  return result;
}
