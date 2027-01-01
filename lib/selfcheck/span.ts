import { checkFields } from '../bridge/field-names.ts';
import type { TextSpan } from '../verify/text.ts';
import { isObj } from './claim-value.ts';

export function parseSpan(raw: unknown, materialId: unknown, path: string): TextSpan {
  if (typeof materialId !== 'string' || !materialId.trim()) throw new Error(path + ' 必须同时指定 materialId');
  if (!isObj(raw)) throw new Error(path + ' 须提供原文起止位置');
  checkFields(raw, ['start', 'end'], path);
  const { start, end } = raw;
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end) || start < 0 || start >= end) {
    throw new Error(path + ' 须满足 0 ≤ start < end，使用原文 UTF-16 整数位置，不含 end');
  }
  return { start, end };
}

export const locationHelp = '请补长摘录，或指定 materialId 和 span（原文 UTF-16 位置，从 0 开始，含 start、不含 end）。';
