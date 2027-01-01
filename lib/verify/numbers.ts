import { comparison, displayBounds, linked, operators, type Bounds, type Comparison } from './interval.ts';
import { clockCalculation, clockMinutes } from '../bridge/filing-clock.ts';
import { unitLabels } from '../ir/units.ts';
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

const labels = { ...unitLabels, none: '无量纲', day: '日', workday: '工作日', month: '月' };
type Unit = UnitTag | 'unknown';
type Token = { raw: string; start: number; end: number; unit: Unit; value: Fraction | null; parts?: Token[]; problem?: string; limit?: Comparison; edge?: 'left' | 'right' | 'chain' };
export type NumberMatch = {
  raw: string; start: number; end: number; sourceUnit: Unit; modelUnit: UnitTag;
  value: number; conversion: string;
};
const unitMap: Record<string, Unit> = {
  元: 'yuan', 分: 'fen', 百分之一分: 'centiFen', 分钱: 'fen', 工作日: 'workday', 计期工作日: 'workday', 月: 'month',
  天: 'day', 日: 'day', 自然日: 'day', 小时: 'hour', 年: 'year', 分钟: 'minute', 秒: 'second',
  人: 'person', 名: 'person', 家: 'organization', 个: 'count', 次: 'occurrence', 件: 'item',
  份: 'copy', 页: 'page', 项: 'project', 票: 'vote', 席: 'seat', 股: 'share', 岁: 'age', 周岁: 'age',
  届: 'termCount', 表决单位: 'votingUnit', 统一计价单位: 'priceUnit', 计价单位: 'priceUnit', 计分单位: 'scoreUnit', 基点: 'basisPoint', 百分比: 'percent', 千分比: 'permille', '%': 'percent', '％': 'percent', '‰': 'permille', 倍: 'multiple',
  户: 'household', 代: 'generation', 交易日: 'tradingDay', 份基金份额: 'fundUnit', 发行单位: 'issuanceUnit',
  交易量或金额单位: 'tradeUnit', 出资或股份单位: 'holdingUnit', 采伐限额单位: 'quotaUnit', '°': 'degree', 度: 'degree',
  网目刻度: 'meshUnit', 统一时长单位: 'periodUnit',
  统一能耗刻度: 'energyUnit', 计息期间单位: 'interestPeriodUnit',
  公斤: 'kilogram', 千克: 'kilogram', 吨: 'tonne', 米: 'metre', 平方米: 'squareMetre', 时: 'clockHour',
  '月份序号': 'monthIndex',
  '年利率刻度': 'annualRateUnit',
  '利息分子单位': 'interestNumerator',
  '印刷业务量单位': 'businessVolume',
  '同口径日序': 'calendarOrWorkdayIndex',
  '同口径天数': 'calendarOrWorkday',
  '受检指标单位': 'inspectionMetric',
  '驾驶记分': 'drivingPoint',
  '条文编号': 'articleNumber',
  '毫米分子': 'heightNumerator',
  '分母减一': 'denominatorPred',
  '速度刻度': 'speedUnit',
  '浓度刻度': 'concentrationUnit',
  '浓度合计刻度': 'concentrationSum',
  '总吨': 'grossTonnage',
  '特别提款权': 'sdr',
  '关税税率刻度': 'tariffRateUnit',
  '区间计量单位': 'bandUnit',
  '个国家': 'country',
  '当日秒数': 'secondOfDay',
  '毫米': 'millimetre',
  '比活度刻度': 'specificActivity',
  '放射性活度刻度': 'radioactivity',
  '面积单位': 'areaUnit',
  '每平方米分': 'fenPerSquareMetre',
  '人均亩数分子': 'muPerPersonNumerator',
  '平方米分子': 'squareMetreNumerator',
  '烟草数量单位': 'tobaccoUnit',
  '每日分': 'dailyFen',
  分贝: 'unknown', 分数: 'unknown', 角: 'jiao', 美元: 'unknown', 港元: 'unknown',
  欧元: 'unknown', 人民币: 'unknown', 成: 'unknown',
  '工日': 'laborDay',
  '名投资者': 'investor',
  '食品数量单位': 'foodUnit',
  '种语言文字': 'languageType',
  '五分之一分': 'fifthFen',
  '吨标准煤分子': 'standardCoalNumerator',
  '蓄积量单位': 'volumeUnit',
  '公顷分子': 'hectareNumerator',
  '评审价百分之一单位': 'adjustedPrice100',
  '净吨': 'netTonnage',
  '摄氏度': 'celsius', '℃': 'celsius', '°C': 'celsius',
  '十分之一摄氏度': 'deciCelsius',
  '架': 'aircraft',
  '克': 'gram',
  '厘米': 'centimetre',
  '储量单位': 'reserveUnit',
  '毫克每立方米': 'milligramsPerCubicMetre',
  '每小时分': 'hourlyFen',
  '厘米分子': 'centimetreNumerator',
  '米制分子': 'metreNumerator',
  '用水量单位': 'waterUnit',
  '评审价万分之一单位': 'adjustedPrice10000',
  '质量单位': 'massUnit',
  '运量单位': 'shipmentUnit',
  '年内日序': 'dayOfYear',
  '长度单位': 'lengthUnit',
  '年数分子': 'yearNumerator',
  '毫升分子': 'millilitreNumerator',
  '化学品数量单位': 'chemicalQuantity',
  '文物件套': 'relicUnit',
  '个委员会': 'committee',
  '剂量单位': 'doseUnit',
  '奖励基数单位': 'rewardBasis',
  '收益权份额': 'incomeShare',
  '立方米分子': 'cubicMetreNumerator',
  '超限差值单位': 'vehicleDelta',
  '放射性指标单位': 'radiationMetric',
  '毫升': 'millilitre',
  '同一权重单位': 'weightUnit',
  '载畜量单位': 'stockingUnit',
  '质量标准限值单位': 'standardLimit',
  '个岗位': 'staffPost',
  '个运行时刻': 'slot',
  '处工资来源': 'wageSource',
  '所法院': 'court',
  '个省份': 'province',
  '个百分之一平方米': 'centiSquareMetre',
  '个区域': 'region',
  '个民族': 'ethnicity',
  '个账户': 'accountCount',
  '个审级': 'instanceCount',
  '事件序号差': 'eventGap',
};

// Longer suffixes must win before their prefixes, e.g. 毫米分子 before 毫米.
// This vocabulary describes quoted text only. Model units come from the registry.
const suffixes = Object.keys(unitMap).sort((a, b) => b.length - a.length)
  .map(key => key === '代' ? '代(?!表|码|理|替|付)' : key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const unitPattern = new RegExp('^(?:个)?(' + suffixes.join('|') + ')');

// Consume ambiguous components too, so an invalid run cannot be repaired by
// quoting just the yuan or a trailing jiao. Punctuation ends a payment.
function minorCurrency(source: string, start: number, end: number, unit: 'yuan' | 'jiao', value: Fraction | null) {
  let previous = unit === 'yuan' ? 100 : 10;
  const denominator = BigInt(previous);
  const sign = /[-负]/.test(source[start]) ? -1n : 1n;
  let problem: string | undefined;
  while (end < source.length) {
    const part = /^\s*([负+-]?[0-9零一二三四五六七八九十百千万亿]+(?:[.点][0-9零一二三四五六七八九]+)?)\s*(角|分(?!钟|贝|数|之))/.exec(source.slice(end));
    if (!part) break;
    end += part[0].length;
    const scale = part[2] === '角' ? 10 : 1;
    const raw = scale === 1 && /^零./.test(part[1]) ? part[1].slice(1) : part[1];
    const digit = /^[0-9零一二三四五六七八九]$/.test(raw) ? chineseToInt(raw) : null;
    if (!value || digit === null || scale >= previous || (BigInt(previous) === denominator && value.denominator !== 1n)) {
      value = null;
      problem = '金额分量重复、顺序或精度不明确，请核对完整金额';
    } else {
      const base = value.numerator * (denominator / value.denominator);
      value = { numerator: base + sign * BigInt(digit * scale), denominator };
    }
    previous = scale;
  }
  const spaces = source.slice(start, end).replace(/[^\s]/g, '');
  if (!/^[ \u3000]*(?:\r?\n[ \u3000]*)?$/.test(spaces)) {
    value = null;
    problem = '金额可能跨栏或跨行，请核对原件中的完整金额';
  }
  return { value, end, problem };
}

// Consume a whole numeric run before validating it. Invalid grouping cannot yield a valid suffix.
function* scalarTokens(text: string): Generator<Token> {
  const source = normalize(text);
  const pattern = /(?:[负+-]\s*)?[0-9零一二三四五六七八九十百千万亿]+(?:[.,点]+[0-9零一二三四五六七八九十百千万亿]+)*(?:[Ee][+-]?\d+)?/g;
  for (let m; (m = pattern.exec(source));) {
    const start = m.index;
    // The 零点 in 距零点660分钟 is the origin, not a decimal prefix.
    if (source[start - 1] === '距' && /^零点[0-9]+分钟/.test(source.slice(start))) {
      pattern.lastIndex = start + 2;
      continue;
    }
    let numericEnd = pattern.lastIndex;
    const tailScale = /^\s+(万亿|[亿万千百])(?=\s*(?:元|分|个|工作日|天|日|小时|月))/.exec(source.slice(numericEnd));
    if (tailScale) numericEnd += tailScale[0].length;
    // The first glyph of these units is also a numeral. Keep the whole
    // suffix, including 千 in 千克 and 十 in 十分之一摄氏度.
    if (numericEnd > start + 1 && /^(?:百分之一分|五分之一分|十分之一摄氏度|百分比|千分比|千克)/.test(source.slice(numericEnd - 1))) numericEnd--;
    const after = source.slice(numericEnd).match(/^\s*/)?.[0].length ?? 0;
    const unitStart = numericEnd + after;
    const u = unitPattern.exec(source.slice(unitStart));
    const prefix = source.slice(Math.max(0, start - 14), start).trimEnd();
    const moneyPrefix = /(?:人民币|[¥￥])$/.test(prefix);
    let end = u ? unitStart + u[0].length : numericEnd;
    let unit: Unit = u ? unitMap[u[1]] ?? 'unknown' : moneyPrefix ? 'yuan' : 'none';
    let value = parseDecimal(source.slice(start, numericEnd).replace(/\s/g, ''));
    // Distinguish date components from durations in quoted text. Only a
    // calendar expression can supply a calendar field, even when values match.
    if (unit === 'degree' && (!/(?:角度|坡度|倾角)(?:为|是|达|超过|不低于)?$/.test(prefix) ||
        /^\s*(?:[cCfFＣＦｃｆ]|摄氏|华氏)/.test(source.slice(end)))) unit = 'unknown';
    if (unit === 'minute' && /(?:当日第|距零点|零点后)$/.test(prefix)) unit = 'minuteOfDay';
    if (unit === 'year' && /^\d{4}年/.test(source.slice(start))) unit = 'calendarYear';
    if (unit === 'month' && !u?.[0].startsWith('个') && (prefix.endsWith('年') || /^\d+日/.test(source.slice(end)))) unit = 'calendarMonth';
    if (unit === 'day' && u?.[1] === '日' && prefix.endsWith('月')) unit = 'calendarDay';
    if (u?.[1] === '分' && prefix.endsWith('时')) unit = 'clockMinute';
    if (unit === 'none' && /年折算日数减一(?:为|是)?$/.test(prefix)) unit = 'yearDaysMinusOne';
    if (unit === 'none' && /年折算单位数减一(?:为|是)?$/.test(prefix)) unit = 'yearScaleMinusOne';
    if (unit === 'none' && /级次(?:为|是)?$/.test(prefix)) unit = 'rank';
    if (unit === 'none' && /每分单位数(?:为|是)?$/.test(prefix)) unit = 'pointsScale';
    if (unit === 'none' && /(?:编号|标识号)(?:为|是)?$/.test(prefix)) unit = 'identifier';
    if (unit === 'none' && /(?:状态码|审查代码)(?:为|是)?$/.test(prefix)) unit = 'statusCode';
    if (unit === 'none' && /时刻序号(?:为|是)?$/.test(prefix)) unit = 'instant';
    if (unit === 'none' && /自然日序号(?:为|是)?$/.test(prefix)) unit = 'dayIndex';
    if (unit === 'none' && /工作日序号(?:为|是)?$/.test(prefix)) unit = 'workdayIndex';
    if (unit === 'none' && /日期编码(?:为|是)?$/.test(prefix) && /^\d{8}$/.test(m[0])) unit = 'ymdKey';
    if (unit === 'none' && /分子(?:为|是)?$/.test(prefix)) unit = 'numerator';
    if (unit === 'none' && /分母(?:为|是)?$/.test(prefix)) unit = 'denominator';
    if (unit === 'none' && /(?<!日期)序号(?:为|是)?$/.test(prefix)) unit = 'ordinal';
    if (unit === 'none' && /日期序号(?:为|是)?$/.test(prefix)) unit = 'dayIndex';
    if (unit === 'fen' && u?.[1] === '分' && !moneyPrefix && !source.startsWith('人民币', end)) unit = 'unknown';
    if (/[0-9][.,]?$/.test(prefix)) value = null;
    if (/^(?:[.,]\s*|\s+|\s+[.,]\s*)\d/.test(source.slice(numericEnd))) value = null;
    if (source[start - 1] === '.' || /[/／]$/.test(prefix) || /^[/／]/.test(source.slice(end))) value = null;
    if (/^[.,点]/.test(source.slice(numericEnd)) && /^[.,点]+\s*(?:元|分|日|天|万|亿|工作日)/.test(source.slice(numericEnd))) value = null;
    if (/^(?:余|多|左右|上下|约|几|数|来)/.test(source.slice(numericEnd)) || /(?:约|大约|约为|近)$/.test(prefix)) value = null;
    if (unit === 'none' && (prefix.endsWith('第') || /^(?:个|份|页|条|号|项|次|章|款|人|件|笔|名|吨|公里|公顷|平方米|英镑|欧元|美元|港币|块|点|秒)/.test(source.slice(numericEnd)))) unit = 'unknown';
    if (unit === 'person' && /^(?:次|日|年|工|民币)/.test(source.slice(end))) unit = 'unknown';
    if (prefix.endsWith('第') && ['person', 'organization', 'count', 'item', 'project', 'occurrence', 'page'].includes(unit)) unit = 'unknown';
    let problem: string | undefined;
    if (unit === 'yuan' || unit === 'jiao') {
      const run = minorCurrency(source, start, end, unit, value);
      ({ value, end, problem } = run);
    }
    if (/^(?:每|\/|／|左右|上下|余|多)/.test(source.slice(end))) value = null;
    pattern.lastIndex = end;
    yield { raw: text.slice(start, end), start, end, unit, value, problem };
  }
}

// Exact ratios within a dimension. A calendar day, month or year has
// no fixed number of elapsed hours. Tonnage and volume are not mass.
const scales: Partial<Record<UnitTag, [string, bigint]>> = {
  tenThousandYuan: ['money', 100000000n], yuan: ['money', 10000n], jiao: ['money', 1000n],
  fifthFen: ['money', 20n], fen: ['money', 100n], centiFen: ['money', 1n],
  celsius: ['temperature', 10n], deciCelsius: ['temperature', 1n],
  gram: ['mass', 1n], kilogram: ['mass', 1000n], tonne: ['mass', 1000000n],
  millimetre: ['length', 1n], centimetre: ['length', 10n], metre: ['length', 1000n],
  squareMetre: ['area', 100n], centiSquareMetre: ['area', 1n],
  second: ['time', 1n], minute: ['time', 60n], hour: ['time', 3600n],
};

function secondsPer(unit: Unit): bigint | undefined {
  return unit === 'hour' ? 3600n : unit === 'minute' ? 60n : unit === 'second' ? 1n : undefined;
}

// Group before filtering by excerpt. An unordered or malformed run is still a
// single span, so neither the first nor the last part can support a total.
function* groupedTokens(text: string): Generator<Token> {
  let pending: (Token & { parts: Token[] }) | undefined;
  for (const token of scalarTokens(text)) {
    const scale = secondsPer(token.unit);
    if (pending) {
      if (scale && !text.slice(pending.end, token.start).trim()) {
        const parts = pending.parts;
        const previous = secondsPer(parts.at(-1)!.unit)!;
        const a = pending.value, b = token.value;
        if (!a || !b || previous <= scale || a.numerator < 0n || b.numerator < 0n ||
          /^[+负＋−－-]/.test(token.raw)) pending.value = null;
        else pending.value = {
          numerator: a.numerator * b.denominator + b.numerator * scale * a.denominator,
          denominator: a.denominator * b.denominator,
        };
        pending.end = token.end;
        if (parts.length < 4) parts.push(token);
        continue;
      }
      yield finishDuration(text, pending);
      pending = undefined;
    }
    if (!scale) { yield token; continue; }
    pending = { ...token, unit: 'second', parts: [token],
      value: token.value && { ...token.value, numerator: token.value.numerator * scale } };
  }
  if (pending) yield finishDuration(text, pending);
}

// Mark both numbers before selecting an excerpt. The right hand side of
// an ASCII hyphen may have been parsed as a signed number.
function* tokens(text: string): Generator<Token> {
  let previous: Token | undefined;
  for (const next of groupedTokens(text)) {
    next.limit = comparison(text, next.start, next.end);
    if (previous) {
      if (previous.limit && next.limit && linked(text, previous.limit, next.limit)) {
        previous.limit.linkedRight = next.limit.linkedLeft = true;
      }
      const join = text.slice(previous.end, next.start).trim();
      if (/^(?:到|至|[-—–~～－])$/.test(join) || (!join && /^[-－]/.test(next.raw))) {
        previous.edge = previous.edge ? 'chain' : 'left';
        next.edge = 'right';
        previous.problem = next.problem = '区间端点不能单独证明确定数值，请引用明确数值的原文';
      }
      yield previous;
    }
    previous = next;
  }
  if (previous) yield previous;
}

function finishDuration(text: string, span: Token & { parts: Token[] }): Token {
  const out = span.parts.length === 1 ? span.parts[0] : { ...span, raw: text.slice(span.start, span.end) };
  const left = text.slice(Math.max(0, span.start - 16), span.start).trimEnd();
  const right = text.slice(span.end, span.end + 16).trimStart();
  // Do not turn an endpoint, a clock reading or the unambiguous fragment
  // of an unsupported expression into an exact duration.
  if (/(?:小时|分钟|秒|\d)\s*(?:到|至|[-—~～]|又)$/.test(left)
    || /(?:[0-9零一二三四五六七八九十百]\s*(?:时|天|工作日)|不满|不到|超过|至少|至多)$/.test(left)
    || /^(?:到|至|[-—~～]|半|又|以内|以上|以下|左右|上下)/.test(right)
    || /^[0-9零一二三四五六七八九十百]+\s*分(?!钟)/.test(right)) out.value = null;
  return out;
}

function durationCalculation(token: Token, target: UnitTag): string {
  if (!token.parts) return '';
  const divisor = secondsPer(target)!;
  return token.parts.map(part => {
    const multiplier = secondsPer(part.unit)!;
    const v = part.value!;
    const n = v.denominator === 1n ? String(v.numerator) : '(' + v.numerator + ' / ' + v.denominator + ')';
    if (multiplier === divisor) return n;
    return multiplier > divisor ? n + ' × ' + multiplier / divisor : n + ' ÷ ' + divisor / multiplier;
  }).join(' + ') + ' = ';
}

function convert(token: Token, target?: UnitTag): number | string {
  if (token.limit) return '单边界或范围不能证明确定数值，请按原文提交显式区间';
  if (token.edge) return token.problem ?? '区间端点';
  if (!token.value) return token.problem ?? '数字格式、分组或精度不明确';
  const source = token.unit;
  if (!target || source === 'unknown') return '单位不明确';
  let { numerator, denominator } = token.value;
  const from = scales[source], to = scales[target];
  if (from && to && from[0] === to[0]) {
    numerator *= from[1];
    denominator *= to[1];
  } else if (source !== target) return `单位不符（${labels[source]}与${labels[target]}）`;
  if (numerator % denominator !== 0n) return '换算结果不能精确表示成模型所需整数';
  const result = Number(numerator / denominator);
  return Number.isSafeInteger(result) ? result : '换算结果超出安全整数精度';
}

function matchedNumber(token: Token, modelUnit: UnitTag, n: number): NumberMatch {
  return {
    raw: token.raw, start: token.start, end: token.end, sourceUnit: token.unit,
    modelUnit, value: n, conversion: `${token.raw} = ${durationCalculation(token, modelUnit)}${n}${modelUnit === 'none' ? '（无量纲）' : labels[modelUnit]}`,
  };
}

// Positions are UTF-16 offsets into the original material, with an exclusive end.
// For selectable day counts, generic 天 and 日 are insufficient. The
// ordinal prefix must be visible inside the cited span as well.
function explicitPeriodLabel(token: Token, unit: UnitTag, text: string, from: number) {
  if (/^\s*序号/.test(text.slice(token.end))) return false;
  if (unit === 'day') return token.raw.endsWith('自然日');
  if (unit === 'workday') return token.raw.endsWith('工作日');
  const prefix = text.slice(Math.max(from, token.start - 14), token.start).trimEnd();
  if (unit === 'dayIndex') return /自然日序号(?:为|是)?$/.test(prefix);
  if (unit === 'workdayIndex') return /工作日序号(?:为|是)?$/.test(prefix);
  return false;
}

function* clockReadings(text: string, from: number, to: number): Generator<NumberMatch> {
  for (const m of text.matchAll(/[0-9]{2}[:：][0-9]{2}/g)) {
    const start = m.index, end = start + m[0].length;
    if (start >= to) break;
    if (start < from || end > to) continue;
    const before = text.slice(Math.max(0, start - 12), start).trimEnd();
    const after = text.slice(end, end + 12).trimStart();
    if (/[0-9]/.test(text[start - 1] ?? '') || /(?:[.+~～至—-]|[0-9][:：]|约|约为|左右|[0-9]到)$/.test(before) ||
      /^(?:[0-9:：~～至—-]|[.][0-9]|左右|到[0-9])/.test(after)) continue;
    const raw = m[0];
    const value = clockMinutes(raw.replace('：', ':'));
    if (value === undefined) continue;
    yield { raw, start, end, sourceUnit: 'minuteOfDay', modelUnit: 'minuteOfDay', value,
      conversion: clockCalculation(raw, value) };
  }
}

/** A lazy, ordered index. Stop tokenizing at the requested end; retain the
 * first following token and resume the same iterator for later excerpts.
 * A token crossing the left boundary is needed for truncation diagnostics. */
function slices<T extends { start: number; end: number }>(iterator: Iterator<T>) {
  const seen: T[] = [];
  let done = false;
  return function* range(from: number, to: number) {
    let lo = 0, hi = seen.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (seen[mid].end <= from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; ; i++) {
      if (i === seen.length) {
        if (done) break;
        const next = iterator.next();
        if (next.done) { done = true; break; }
        seen.push(next.value);
      }
      const token = seen[i];
      if (token.start >= to) break;
      if (token.end > from) yield token;
    }
  };
}

export function numberIndex(text: string) {
  const clocks = slices(clockReadings(text, 0, text.length));
  const numbers = slices(tokens(text));
  return { text, numbers, *clocks(from: number, to: number) {
    for (const match of clocks(from, to)) if (match.start >= from && match.end <= to) yield match;
  } };
}

type IndexedSource = string | ReturnType<typeof numberIndex>;

export type IntervalMatch = {
  raw: string; start: number; end: number; bounds: Bounds;
  conversion: string;
};

type IntervalResult = { ok: true; match: IntervalMatch } | { ok: false; reason: string };

// Use an explicit numeric pair in the original material, not two numbers found
// independently. Only the first unit in a simple pair may be elided.
export function matchInterval(source: ReturnType<typeof numberIndex>, bounds: Bounds, from: number, to: number): IntervalResult {
  const { text } = source;
  if (!Object.hasOwn(labels, bounds.unit)) return { ok: false, reason: '区间单位不明确' };
  const requested = operators.filter(op => bounds[op] !== undefined);
  const hit = (start: number, end: number): IntervalResult => {
    const raw = text.slice(start, end);
    return { ok: true, match: { raw, start, end, bounds, conversion: raw + ' = ' + displayBounds(bounds) + ' ' + labels[bounds.unit] } };
  };
  let left: Token | undefined;
  let prior: Comparison | undefined;
  for (const token of source.numbers(from, to)) {
    if (token.start < from || token.end > to) continue;
    const limit = token.limit;
    if (limit) {
      left = undefined;
      const good = !token.edge && !limit.invalid && limit.start >= from && limit.end <= to &&
        convert({ ...token, limit: undefined }, bounds.unit) === bounds[limit.op];
      if (!good) { prior = undefined; continue; }
      if (requested.length === 1 && !limit.linkedLeft && !limit.linkedRight) return hit(limit.start, limit.end);
      if (requested.length === 2 && prior && !prior.linkedLeft && !limit.linkedRight && prior.op !== limit.op && linked(text, prior, limit)) {
        return hit(prior.start, limit.end);
      }
      prior = limit;
      continue;
    }
    prior = undefined;
    if (token.edge === 'left') { left = token; continue; }
    if (left && token.edge === 'right' && /^(?:至|到|～|~|—|–)$/.test(text.slice(left.end, token.start).trim())) {
      const { start } = left, { end } = token;
      const a = { ...left, edge: undefined }, b = { ...token, edge: undefined };
      if (!a.value || !b.value) continue;
      if (a.unit === 'none' && b.unit !== 'none') {
        if (/[百千万亿萬億佰仟]/.test(token.raw)) continue;
        a.unit = b.unit;
      }
      if (convert(a, bounds.unit) !== bounds.gte || convert(b, bounds.unit) !== bounds.lte) continue;
      if (!/^\s*[（(]不含/.test(text.slice(end, end + 12))) return hit(start, end);
    }
    left = undefined;
  }
  return { ok: false, reason: '边界与同一处原文的比较符、单位或精度不符，不能拼接两条独立数值' };
}

// Tokenize the enclosing material so an excerpt cannot start in the middle of an amount.
function readings(source: IndexedSource, from: number, to: number) {
  return typeof source === 'string' ? clockReadings(source, from, to) : source.clocks(from, to);
}

function within(source: IndexedSource, from: number, to: number) {
  return typeof source === 'string' ? tokens(source) : source.numbers(from, to);
}

export function matchNumber(source: IndexedSource, expected: number, modelUnit?: UnitTag, from = 0,
  to = typeof source === 'string' ? source.length : source.text.length, explicitPeriod = false):
  { ok: true; match: NumberMatch } | { ok: false; reason: string } {
  if (!Number.isSafeInteger(expected)) return { ok: false, reason: '数值参数超出安全整数精度' };
  const text = typeof source === 'string' ? source : source.text;
  const misses: string[] = [];
  if (modelUnit === 'minuteOfDay') {
    for (const match of readings(source, from, to)) if (match.value === expected) return { ok: true, match };
  }
  for (const token of within(source, from, to)) {
    if (token.start >= to) break;
    if (token.end <= from) continue;
    if (token.start < from || token.end > to) {
      if (misses.length < 6) misses.push('摘录截断了完整数字或单位');
      continue;
    }
    const n = convert(token, modelUnit);
    if (explicitPeriod && modelUnit && !explicitPeriodLabel(token, modelUnit, text, from)) {
      if (misses.length < 6) misses.push('原文须明确标注自然日或工作日，日序不能代替天数');
      continue;
    }
    if (n === expected && modelUnit) {
      return { ok: true, match: matchedNumber(token, modelUnit, n) };
    }
    if (misses.length < 6) misses.push(`${token.raw.slice(0, 60)}（${typeof n === 'number' ? `换算得到 ${n}` : n}）`);
  }
  return { ok: false, reason: `数值参数 ${expected} 未匹配。${misses.join('，') || '摘录中没有完整数字'}` };
}

/** Index a verified excerpt once for every unit actually requested by the
 * argument. The number of distinct units is bounded by the model vocabulary. */
export function indexNumbers(
  source: IndexedSource, from: number, to: number, requested: Set<UnitTag>,
): Map<UnitTag, Map<number, NumberMatch>> {
  const indexed = new Map<UnitTag, Map<number, NumberMatch>>();
  for (const tag of requested) indexed.set(tag, new Map());
  for (const token of within(source, from, to)) {
    if (token.start >= to) break;
    if (token.start < from || token.end > to) continue;
    for (const [tag, found] of indexed) {
      const n = convert(token, tag);
      if (typeof n !== 'number' || found.has(n)) continue;
      found.set(n, matchedNumber(token, tag, n));
    }
  }
  const times = indexed.get('minuteOfDay');
  if (times) for (const match of readings(source, from, to)) {
    if (!times.has(match.value)) times.set(match.value, match);
  }
  return indexed;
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
