// Numeric parsing helpers for Chinese/Arabic numerals (article labels and evidence value checks).

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

export function chineseToInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^[零〇一二三四五六七八九十百千万两]+$/.test(s)) return null;
  let total = 0;
  let section = 0;
  let number = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch];
    } else if (ch === '十' || ch === '百' || ch === '千') {
      const unit = ch === '十' ? 10 : ch === '百' ? 100 : 1000;
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
    } else if (ch === '万') {
      section = (section + number) * 10000;
      total += section;
      section = 0;
      number = 0;
    }
  }
  return total + section + number;
}

export function extractNumbersFromText(text: string): number[] {
  const norm = text.replace(/[\s\u3000]+/g, '');
  const out = new Set<number>();
  for (const m of norm.matchAll(/\d+(?:\.\d+)?/g)) {
    out.add(Number(m[0]));
  }
  for (const m of norm.matchAll(/[零〇一二三四五六七八九十百千万两]+/g)) {
    const n = chineseToInt(m[0]);
    if (n !== null && Number.isFinite(n)) out.add(n);
  }
  return [...out];
}
