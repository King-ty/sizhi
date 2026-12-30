// Developer tools only. This module does not belong to the runtime catalog.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { leanEnv, leanPrefix } from './bridge-compile.mjs';

export type Declaration = {
  owner: string; kind: string; typeHash: string; valueHash: string | null; refs: string[];
  digest: string; line?: number; code?: string; generatedFrom?: string;
};
type LeanRow = Omit<Declaration, 'digest'> & { name: string; range: [number, number, number, number] | null };
export type SourceIndex = {
  toolchain: string;
  matches: Record<string, string[]>;
  declarations: Record<string, Declaration>;
};

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const identifier = /^[a-zA-Z_][a-zA-Z_0-9']*(?:\.[a-zA-Z_][a-zA-Z_0-9']*)*$/;

function sourceLines(upstream: string, prefix: string) {
  const cache = new Map<string, string[]>();
  return (owner: string) => {
    let lines = cache.get(owner);
    if (!lines) {
      if (!identifier.test(owner)) throw new Error('编译模块名无效。');
      const root = owner.startsWith('CnLaw.') ? upstream : join(prefix, 'src', 'lean');
      const file = join(root, owner.replaceAll('.', '/') + '.lean');
      lines = readFileSync(file, 'utf8').split(/\r?\n/);
      cache.set(owner, lines);
    }
    return lines;
  };
}

function excerpt(lines: string[], bounds: NonNullable<LeanRow['range']>) {
  const [start, column, end, last] = bounds;
  if (start < 1 || end < start || end > lines.length) throw new Error('Lean 源码行号失效，请重新编译上游。');
  // Lean Position columns count code points, not UTF-16 code units.
  const selected = lines.slice(start - 1, end);
  const i = selected.length - 1;
  selected[i] = Array.from(selected[i]).slice(0, last).join('');
  selected[0] = Array.from(selected[0]).slice(column).join('');
  return selected.join('\n');
}

function readIndex(output: string, upstream: string, prefix: string): SourceIndex {
  const input = readFileSync(output, 'utf8').trimEnd().split('\n');
  const links = JSON.parse(input.shift()!) as [string, string][];
  const matches: SourceIndex['matches'] = Object.create(null);
  const declarations: SourceIndex['declarations'] = Object.create(null);
  const lines = sourceLines(upstream, prefix);
  for (const line of input) {
    const { name, owner, kind, typeHash, valueHash, refs, range } = JSON.parse(line) as LeanRow;
    if (Object.hasOwn(declarations, name)) throw new Error('Lean 重复输出声明 ' + name);
    const code = range && excerpt(lines(owner), range);
    // A line shift in an unrelated part of the file must not create a change.
    const digest = sha(JSON.stringify([owner, kind, typeHash, valueHash, refs, code]));
    declarations[name] = { owner, kind, typeHash, valueHash, refs, digest,
      ...(range && code ? { line: range[0], code } : {}) };
  }
  for (const [key, name] of links) {
    const d = declarations[name];
    if (!d || !key.startsWith(d.owner + '#')) throw new Error('编译器返回了错误的出处模块 ' + key);
    (matches[key] ??= []).push(name);
    if (!d.line) {
      const local = d.refs.filter(dep => declarations[dep]?.owner === d.owner && declarations[dep].line);
      if (local.length === 1) d.generatedFrom = local[0];
    }
  }
  for (const names of Object.values(matches)) names.sort();
  return { toolchain: readFileSync('lean-toolchain', 'utf8').trim(), matches, declarations };
}

/** Only names already compiled into the pinned build may be imported. The
 * lookup file is data. Never splice a selector, comment or user text into Lean. */
export function leanSourceIndex(upstream: string, keys: readonly string[]): SourceIndex {
  const prefix = leanPrefix();
  const library = join(upstream, '.lake', 'build', 'lib', 'lean');
  const standard = join(prefix, 'lib', 'lean');
  const modules = new Set<string>();
  const queries: string[] = [];
  for (const key of [...new Set(keys)].sort()) {
    const [owner, name, extra] = key.split('#');
    if (!identifier.test(owner) || !name || !identifier.test(name) || extra !== undefined) continue;
    const local = owner.startsWith('CnLaw.');
    if (!local && !owner.startsWith('Init.') && !owner.startsWith('Std.')) continue;
    const file = owner.replaceAll('.', '/');
    if (!existsSync(join(local ? library : standard, file + '.olean'))) continue;
    if (local && !existsSync(join(upstream, file + '.lean'))) continue;
    modules.add(owner);
    queries.push(owner + '\t' + name);
  }
  const dir = mkdtempSync(join(tmpdir(), 'sizhi-unit-review-'));
  try {
    const request = join(dir, 'requests.tsv'), output = join(dir, 'index.jsonl');
    writeFileSync(request, queries.join('\n'));
    const imports = [...modules].sort().map(m => 'import ' + m);
    const driver = readFileSync('bridge/review/UnitSources.lean', 'utf8');
    execFileSync('lean', ['--stdin'], {
      env: leanEnv({ LEAN_PATH: [library, standard].join(delimiter), SIZHI_UNIT_REQUEST: request, SIZHI_UNIT_RESULT: output }),
      input: [...imports, driver].join('\n'), encoding: 'utf8', maxBuffer: 8 << 20,
    });
    return readIndex(output, upstream, prefix);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
