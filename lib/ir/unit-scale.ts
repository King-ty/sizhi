import { unitLabels, type UnitTag } from './units.ts';

// One table covers textual evidence, explicit shared facts and model inputs.
// Only exact, context-free ratios are listed. Calendar, trading and business
// days, dates, rates and arbitrary scoring conventions never imply a ratio.
const scales: Partial<Record<UnitTag, [string, bigint]>> = {
  tenThousandYuan: ['money', 100000000n], yuan: ['money', 10000n], jiao: ['money', 1000n],
  fifthFen: ['money', 20n], fen: ['money', 100n], centiFen: ['money', 1n],
  celsius: ['temperature', 10n], deciCelsius: ['temperature', 1n],
  gram: ['mass', 1n], kilogram: ['mass', 1000n], tonne: ['mass', 1000000n],
  millimetre: ['length', 1n], centimetre: ['length', 10n], metre: ['length', 1000n],
  squareMetre: ['area', 100n], centiSquareMetre: ['area', 1n],
  second: ['time', 1n], minute: ['time', 60n], hour: ['time', 3600n],
};

export type UnitRatio = { from: UnitTag; to: UnitTag; numerator: number; denominator: number };

export function unitRatio(from?: UnitTag, to?: UnitTag): UnitRatio | undefined {
  if (!from || !to || !Object.hasOwn(unitLabels, from) || !Object.hasOwn(unitLabels, to)) return;
  if (from === to) return { from, to, numerator: 1, denominator: 1 };
  const a = scales[from], b = scales[to];
  if (!a || !b || a[0] !== b[0]) return;
  let gcd = a[1], rest = b[1];
  while (rest) [gcd, rest] = [rest, gcd % rest];
  const numerator = Number(a[1] / gcd), denominator = Number(b[1] / gcd);
  if (Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)) return { from, to, numerator, denominator };
}

export function exactInteger(n: bigint, d: bigint, ratio: UnitRatio): number | string {
  const numerator = n * BigInt(ratio.numerator);
  const denominator = d * BigInt(ratio.denominator);
  if (numerator % denominator !== 0n) return '换算结果不能精确表示成模型所需整数';
  const result = Number(numerator / denominator);
  return Number.isSafeInteger(result) ? result : '换算结果超出安全整数精度';
}

export function convertInteger(value: number, ratio: UnitRatio): number | string {
  if (!Number.isSafeInteger(value)) return '原值必须为安全整数';
  return exactInteger(BigInt(value), 1n, ratio);
}

// For a positive scale, the model predicate argument >= cut changes at the
// least source integer x with x * numerator >= cut * denominator. BigInt
// division truncates towards zero, so negative cuts need no increment.
export function sourceCut(cut: number, ratio: UnitRatio): number {
  const n = BigInt(cut) * BigInt(ratio.denominator), d = BigInt(ratio.numerator);
  return Number(n / d + (n % d > 0n ? 1n : 0n));
}

export function conversionText(ratio: UnitRatio) {
  const { from, to, numerator, denominator } = ratio;
  const label = (unit: UnitTag) => unitLabels[unit] || '无量纲';
  if (from === to) return label(from) + '（不换算）';
  return label(from) + (numerator === 1 ? '' : ' × ' + numerator)
    + (denominator === 1 ? '' : ' ÷ ' + denominator) + ' → ' + label(to);
}
