import type { UnitTag } from '../ir/types.ts';

const glyphs: Record<string, string> = {
  〇: '零', 壹: '一', 贰: '二', 貳: '二', 两: '二', 兩: '二', 叁: '三', 參: '三', 肆: '四', 伍: '五',
  陆: '六', 陸: '六', 柒: '七', 捌: '八', 玖: '九', 拾: '十', 佰: '百', 仟: '千', 萬: '万', 億: '亿',
  點: '点', 圆: '元', 圓: '元', '，': ',', '．': '.', '−': '-', '－': '-', '＋': '+',
};
const digits = '零一二三四五六七八九';
const smallPowers: Record<string, number> = { 千: 1000, 百: 100, 十: 10 };
const powers: Record<string, bigint> = { 千: 1000n, 百: 100n, 万: 10000n, 亿: 100000000n, 万亿: 1000000000000n };

function normalize(text: string): string {
  return text.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[〇壹贰貳两兩叁參肆伍陆陸柒捌玖拾佰仟萬億點圆圓，．−－＋]/g, c => glyphs[c]);
}

// Refuse shorthand such as 一百二, where the omitted power would have to be guessed.
function chineseInteger(s: string): bigint | null {
  if (!s || s.length > 64) return null;
  if (/^[零一二三四五六七八九]+$/.test(s)) return BigInt([...s].map(c => digits.indexOf(c)).join(''));
  for (const power of ['亿', '万']) {
    const pos = s.indexOf(power);
    if (pos < 0) continue;
    if (!pos || s.lastIndexOf(power) !== pos) return null;
    const prefix = chineseInteger(s.slice(0, pos));
    const rest = s.slice(pos + 1);
    if (!prefix || (rest && !rest.startsWith('零') && !/[十百千万]/.test(rest))) return null;
    const tail = rest ? chineseInteger(rest.replace(/^零/, '')) : 0n;
    if (tail === null || tail >= powers[power]) return null;
    return prefix * powers[power] + tail;
  }
  let last = 10000, sum = 0, pending = 0, zero = false;
  for (const c of s) {
    const digit = digits.indexOf(c);
    if (digit >= 0) {
      if (pending) return null;
      if (!digit) {
        if (!sum || zero) return null;
        zero = true;
      } else pending = digit;
    } else {
      const scale = smallPowers[c];
      if (!scale || scale >= last || (!pending && !(scale === 10 && !sum))) return null;
      sum += scale * (pending || 1);
      last = scale;
      pending = 0;
      zero = false;
    }
  }
  if ((pending && last > 10 && !zero) || (zero && !pending)) return null;
  return BigInt(sum + pending);
}

export function chineseToInt(raw: string): number | null {
  const s = normalize(raw.trim());
  if (!s || s.length > 64) return null;
  const n = /^\d+$/.test(s) ? BigInt(s) : chineseInteger(s);
  return n !== null && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
}

type Fraction = { numerator: bigint; denominator: bigint };

function parseDecimal(token: string): Fraction | null {
  if (!token || token.length > 80) return null;
  const sign = /^[-负]/.test(token) ? -1n : 1n;
  const raw = token.replace(/^[-+负]/, '');
  const arabic = /^\d/.test(raw);
  const suffix = arabic || raw.includes('点') ? raw.match(/万亿$|[万亿千百]$/)?.[0] : undefined;
  const body = suffix ? raw.slice(0, -suffix.length) : raw;
  const factor = suffix ? powers[suffix] : 1n;
  let integer: bigint | null;
  let decimal = '';
  if (arabic) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(body)) return null;
    const [whole, tail] = body.split('.');
    integer = BigInt(whole.replaceAll(',', ''));
    decimal = tail || '';
  } else {
    const [whole, tail, extra] = body.split('点');
    if (extra !== undefined || (tail !== undefined && !/^[零一二三四五六七八九]+$/.test(tail))) return null;
    integer = chineseInteger(whole);
    if (integer === null) return null;
    decimal = [...(tail ?? '')].map(c => digits.indexOf(c)).join('');
  }
  const denominator = 10n ** BigInt(decimal.length);
  return { numerator: sign * factor * (integer * denominator + BigInt(decimal || '0')), denominator };
}

const labels = { none: '无量纲', yuan: '元', fen: '分', day: '日', workday: '工作日', month: '月', year: '年', hour: '小时' };
type Unit = UnitTag | 'unknown';
type Token = { raw: string; start: number; end: number; unit: Unit; value: Fraction | null };
export type NumberMatch = {
  raw: string; start: number; end: number; sourceUnit: Unit; modelUnit: UnitTag;
  value: number; conversion: string;
};
const unitMap: Record<string, Unit> = {
  元: 'yuan', 分: 'fen', 分钱: 'fen', 工作日: 'workday', 计期工作日: 'workday', 月: 'month',
  天: 'day', 日: 'day', 自然日: 'day', 小时: 'hour',
};
const unitPattern = /^(?:个)?(计期工作日|工作日|自然日|小时|分钟|分钱|分贝|分数|天|日|月|元|分|角|年|时|%|％|岁|美元|港元|欧元|人民币|公斤|千克|米|倍|成)/;

// Consume a whole numeric run before validating it. Invalid grouping cannot yield a valid suffix.
function* tokens(text: string): Generator<Token> {
  const source = normalize(text);
  const pattern = /(?:[负+-]\s*)?[0-9零一二三四五六七八九十百千万亿]+(?:[.,点]+[0-9零一二三四五六七八九十百千万亿]+)*(?:[Ee][+-]?\d+)?/g;
  for (let m; (m = pattern.exec(source));) {
    const start = m.index;
    let numericEnd = pattern.lastIndex;
    const tailScale = /^\s+(万亿|[亿万千百])(?=\s*(?:元|分|个|工作日|天|日|小时|月))/.exec(source.slice(numericEnd));
    if (tailScale) numericEnd += tailScale[0].length;
    const after = source.slice(numericEnd).match(/^\s*/)?.[0].length ?? 0;
    const unitStart = numericEnd + after;
    const u = unitPattern.exec(source.slice(unitStart));
    const prefix = source.slice(Math.max(0, start - 8), start).trimEnd();
    const moneyPrefix = /(?:人民币|[¥￥])$/.test(prefix);
    let end = u ? unitStart + u[0].length : numericEnd;
    let unit: Unit = u ? unitMap[u[1]] ?? 'unknown' : moneyPrefix ? 'yuan' : 'none';
    let value = parseDecimal(source.slice(start, numericEnd).replace(/\s/g, ''));
    if (unit === 'fen' && u?.[1] === '分' && !moneyPrefix && !source.startsWith('人民币', end)) unit = 'unknown';
    if (/[0-9][.,]?$/.test(prefix)) value = null;
    if (/^(?:[.,]\s*|\s+|\s+[.,]\s*)\d/.test(source.slice(numericEnd))) value = null;
    if (source[start - 1] === '.' || /[~～/／]$/.test(prefix) || /^[~～至/／]/.test(source.slice(end))) value = null;
    if (/[0-9]+(?:至|到)$/.test(prefix) || /^[0-9]+(?:[-—~～至]|到)/.test(source.slice(start))) value = null;
    if (/^[.,点]/.test(source.slice(numericEnd)) && /^[.,点]+\s*(?:元|分|日|天|万|亿|工作日)/.test(source.slice(numericEnd))) value = null;
    if (/^(?:余|多|左右|上下|约|几|数|来)/.test(source.slice(numericEnd)) || /(?:约|大约|约为|近)$/.test(prefix)) value = null;
    if (unit === 'none' && (prefix.endsWith('第') || /^(?:个|份|页|条|号|项|次|章|款|人|件|笔|名|吨|公里|公顷|平方米|英镑|欧元|美元|港币|块|点|秒)/.test(source.slice(numericEnd)))) unit = 'unknown';
    if (unit === 'yuan') {
      const cents = /^([0-9零一二三四五六七八九]角)?(零?[0-9零一二三四五六七八九]分)?/.exec(source.slice(end));
      if (cents?.[0]) {
        const tenth = cents[1] ? chineseToInt(cents[1][0]) : 0;
        const hundredth = cents[2] ? chineseToInt(cents[2].slice(-2, -1)) : 0;
        if (value?.denominator === 1n && tenth !== null && hundredth !== null) {
          const sign = /^[-负]/.test(m[0]) ? -1n : 1n;
          value = { numerator: value.numerator * 100n + sign * BigInt(tenth * 10 + hundredth), denominator: 100n };
        } else value = null;
        end += cents[0].length;
      }
      if (/^[0-9零一二三四五六七八九]+[角分]/.test(source.slice(end))) value = null;
    }
    if (/^(?:每|\/|／|左右|上下|余|多)/.test(source.slice(end))) value = null;
    pattern.lastIndex = end;
    yield { raw: text.slice(start, end), start, end, unit, value };
  }
}

function convert(token: Token, target?: UnitTag): number | string {
  if (!token.value) return '数字格式、分组或精度不明确';
  const source = token.unit;
  if (!target || source === 'unknown') return '单位不明确';
  let { numerator, denominator } = token.value;
  if (source === 'yuan' && target === 'fen') numerator *= 100n;
  else if (source === 'fen' && target === 'yuan') denominator *= 100n;
  else if (source !== target) return `单位不符（${labels[source]}与${labels[target]}）`;
  if (numerator % denominator !== 0n) return '换算结果不能精确表示成模型所需整数';
  const result = Number(numerator / denominator);
  return Number.isSafeInteger(result) ? result : '换算结果超出安全整数精度';
}

// Positions are UTF-16 offsets into the original material, with an exclusive end.
// Tokenize the enclosing material so an excerpt cannot start in the middle of an amount.
export function matchNumber(text: string, expected: number, modelUnit?: UnitTag, from = 0, to = text.length):
  { ok: true; match: NumberMatch } | { ok: false; reason: string } {
  if (!Number.isSafeInteger(expected)) return { ok: false, reason: '数值参数超出安全整数精度' };
  const misses: string[] = [];
  for (const token of tokens(text)) {
    if (token.start >= to) break;
    if (token.end <= from) continue;
    if (token.start < from || token.end > to) {
      if (misses.length < 6) misses.push('摘录截断了完整数字或单位');
      continue;
    }
    const n = convert(token, modelUnit);
    if (n === expected && modelUnit) {
      return { ok: true, match: {
        raw: token.raw, start: token.start, end: token.end, sourceUnit: token.unit,
        modelUnit, value: n, conversion: `${token.raw} = ${n}${modelUnit === 'none' ? '（无量纲）' : labels[modelUnit]}`,
      } };
    }
    if (misses.length < 6) misses.push(`${token.raw.slice(0, 60)}（${typeof n === 'number' ? `换算得到 ${n}` : n}）`);
  }
  return { ok: false, reason: `数值参数 ${expected} 未匹配。${misses.join('，') || '摘录中没有完整数字'}` };
}

export function extractNumbersFromText(text: string): number[] {
  const out = new Set<number>();
  for (const token of tokens(text)) {
    if (token.unit === 'unknown') continue;
    const value = convert(token, token.unit);
    if (typeof value === 'number') out.add(value);
  }
  return [...out];
}
