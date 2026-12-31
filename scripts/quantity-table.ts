import type { InputRule, UnitSelection } from '../lib/bridge/quantity.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UnitRegistry } from './quantity-coverage.ts';
import { unitLabels, type UnitTag } from '../lib/ir/units.ts';

export function loadUnitRegistry(root: string): UnitRegistry {
  const dir = join(root, 'config', 'units');
  const reviewedAt = readFileSync(join(dir, 'upstream.txt'), 'utf8').trim();
  if (!/^[a-f0-9]{40}$/.test(reviewedAt)) throw new Error('缺少单位表核对版本');
  const rows = (file: string) => readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
    .filter(line => line !== '' && !line.startsWith('#')).map(line => line.split('\t'));
  const sources = new Map<string, { unit: UnitTag; basis: string; condition?: string; selection?: UnitSelection; inputRule?: InputRule }>();
  for (const [id, unit, basis, condition, selector, inputRule, extra] of rows('sources.tsv')) {
    if (!id || !basis?.trim() || !Object.hasOwn(unitLabels, unit) || sources.has(id) || extra !== undefined) {
      throw new Error('无效或重复的单位来源 ' + id);
    }
    if (inputRule !== undefined && (unit !== 'ymdKey' || (inputRule !== 'validYmd' && inputRule !== 'validYmd8'))) {
      throw new Error('无效的参数约束 ' + id);
    }
    const selection: UnitSelection | undefined = selector ? JSON.parse(selector) : undefined;
    if (selector && !selection) throw new Error('缺少单位选择条件 ' + id);
    sources.set(id, { unit: unit as UnitTag, basis, ...(condition ? { condition } : {}), ...(selection ? { selection } : {}), ...(inputRule ? { inputRule } : {}) });
  }
  const unused = new Set(sources.keys());
  const entries: UnitRegistry['entries'] = [];
  for (const [model, signature, ...bindings] of rows('bindings.tsv')) {
    if (!model || !/^[a-f0-9]{64}$/.test(signature) || bindings.length === 0) throw new Error('单位表缺少模型或签名 ' + model);
    for (const binding of bindings) {
      const split = binding.lastIndexOf('=');
      const id = binding.slice(split + 1);
      const source = sources.get(id);
      unused.delete(id);
      if (!source || split <= 0) throw new Error('缺少单位来源 ' + model + '/' + binding);
      entries.push({ key: model + '/' + binding.slice(0, split), signature, ...source });
    }
  }
  if (unused.size) throw new Error('单位来源未被任何位置引用 ' + unused.values().next().value);
  return { reviewedAt, entries };
}
