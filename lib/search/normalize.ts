// Deterministic pure TS normalization (no ICU locale drift across hosts).

const CN_DIGITS: Record<string, number> = {
  '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
};

export function normWs(s: unknown): string {
  return String(s ?? '').replace(/[\s\u3000\u00a0\u200b]+/g, '');
}

export function chineseNumeralToInt(raw: string): number | null {
  if (!raw) return null;
  if (/^[0-9]+$/.test(raw)) return parseInt(raw, 10);
  let total = 0;
  let section = raw;
  if (section.includes('万')) {
    const [head, rest] = section.split('万');
    const h = head ? cnSection(head) : 1;
    if (h === null) return null;
    total += h * 10000;
    section = rest || '';
  }
  const secVal = section ? cnSection(section) : 0;
  if (secVal === null) return null;
  return total + secVal;
}

function cnSection(s: string): number | null {
  if (!s) return 0;
  let result = 0;
  if (s.includes('千')) {
    const [h, rest] = s.split('千');
    const hv = h ? CN_DIGITS[h] : 1;
    if (hv === undefined) return null;
    result += hv * 1000;
    s = rest || '';
  }
  if (s.includes('百')) {
    const [h, rest] = s.split('百');
    const hv = h ? CN_DIGITS[h] : 1;
    if (hv === undefined) return null;
    result += hv * 100;
    s = rest || '';
  }
  if (s.includes('十')) {
    const [a, b] = s.split('十');
    const tv = a ? CN_DIGITS[a] : 1;
    if (tv === undefined) return null;
    result += tv * 10;
    if (b) {
      const ov = CN_DIGITS[b];
      if (ov === undefined) return null;
      result += ov;
    }
    return result;
  }
  let last = 0;
  for (const ch of s) {
    if (!(ch in CN_DIGITS)) return null;
    last = CN_DIGITS[ch];
  }
  return result + last;
}

export function normalizeArticleNumbers(text: string): string {
  return text.replace(/第([零一二三四五六七八九十百千万两0-9]+)条/g, (full, numStr: string) => {
    const v = chineseNumeralToInt(numStr);
    return v !== null ? `第${v}条` : full;
  });
}

export function normalizeSearchText(s: unknown): string {
  return normalizeArticleNumbers(normWs(s)).toLowerCase();
}

export function splitQueryTerms(query: string): string[] {
  const rawParts = String(query || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const part of rawParts) {
    const n = normalizeSearchText(part);
    if (n && !seen.has(n)) {
      seen.add(n);
      terms.push(n);
    }
  }
  if (terms.length === 0) throw new Error('搜索关键词不能为空');
  return terms.slice(0, 20);
}

export function extractContextSnippet(rawText: string, rawIndex: number, matchLen: number, radius = 36): string {
  const start = Math.max(0, rawIndex - radius);
  const end = Math.min(rawText.length, rawIndex + Math.max(1, matchLen) + radius);
  return `${start > 0 ? '…' : ''}${rawText.slice(start, end).replace(/\s+/g, ' ')}${end < rawText.length ? '…' : ''}`;
}

export function findBestRawSnippet(rawText: string, terms: string[], fullNormQuery = ''): string {
  const raw = String(rawText || '');
  if (!raw) return '';
  if (terms.length === 0) return extractContextSnippet(raw, 0, 1, 36);
  const probes = fullNormQuery ? [fullNormQuery, ...terms] : terms;
  for (const probe of probes) {
    const artMatch = /^第(\d+)条$/.exec(probe);
    if (artMatch) {
      const re = /第([零一二三四五六七八九十百千万两0-9]+)条/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        if (chineseNumeralToInt(m[1]) === Number(artMatch[1])) {
          return extractContextSnippet(raw, m.index, m[0].length, 36);
        }
      }
    }
    const lowerRaw = raw.toLowerCase();
    const idx = lowerRaw.indexOf(probe.toLowerCase());
    if (idx >= 0) return extractContextSnippet(raw, idx, probe.length, 36);
  }
  const firstTermPos = terms.map((t) => raw.toLowerCase().indexOf(t.toLowerCase())).filter((i) => i >= 0);
  if (firstTermPos.length > 0) {
    const pos = Math.min(...firstTermPos);
    return extractContextSnippet(raw, pos, terms[0].length, 36);
  }
  return extractContextSnippet(raw, 0, Math.min(20, raw.length), 36);
}

export function mapNormIndexToRaw(rawText: string, normIndex: number): number {
  let count = 0;
  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (/[\s\u3000\u00a0\u200b]/.test(ch)) continue;
    if (count === normIndex) return i;
    count += 1;
  }
  return rawText.length;
}
