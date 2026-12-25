import type { CorpusBundle, CorpusFileEntry } from './types.ts';
import { normWs } from './text.ts';

export interface DiffSeg {
  type: 'same' | 'del' | 'add';
  text: string;
}

export interface QuickQuoteMatch {
  status: 'empty' | 'hit' | 'partial-hit' | 'miss';
  normalizedLength: number;
  matchedFile?: string;
  matchedLawId?: string;
  matchedArticle?: string;
  matchedSha256?: string;
  matchedSnippet?: string;
  referenceSnippet?: string;
  message: string;
}

// Character-level LCS diff on whitespace-normalized strings (bounded for keystroke-speed use).
export function diffChars(rawA: string, rawB: string, maxLen = 240): DiffSeg[] {
  const a = Array.from(normWs(rawA).slice(0, maxLen));
  const b = Array.from(normWs(rawB).slice(0, maxLen));
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const segs: DiffSeg[] = [];
  const push = (type: DiffSeg['type'], ch: string) => {
    const last = segs[segs.length - 1];
    if (last && last.type === type) last.text += ch;
    else segs.push({ type, text: ch });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push('same', a[i]); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push('del', a[i]); i += 1; }
    else { push('add', b[j]); j += 1; }
  }
  while (i < n) { push('del', a[i]); i += 1; }
  while (j < m) { push('add', b[j]); j += 1; }
  return segs;
}

function bigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

// Longest common contiguous substring of a and b (bounded), returns length and start index in b.
function longestCommonBlock(a: string, b: string): { len: number; startInB: number; startInA: number } {
  const n = a.length;
  const m = b.length;
  let row = new Uint32Array(m + 1);
  let best = 0;
  let endB = 0;
  let startA = 0;
  for (let i = 1; i <= n; i += 1) {
    const cur = new Uint32Array(m + 1);
    for (let j = 1; j <= m; j += 1) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = row[j - 1] + 1;
        if (cur[j] > best) {
          best = cur[j];
          endB = j - best;
          startA = i - best;
        }
      }
    }
    row = cur;
  }
  return { len: best, startInB: endB, startInA: startA };
}

function pickReferenceWindow(normFile: string, nq: string): { snippet: string; matchLen: number; matchStart: number } {
  const bSlice = normFile.slice(0, 1600);
  const aSlice = nq.slice(0, 400);
  const lcs = longestCommonBlock(aSlice, bSlice);
  if (lcs.len === 0) return { snippet: normFile.slice(0, Math.min(160, aSlice.length)), matchLen: 0, matchStart: 0 };
  // Align reference slice 1:1 with user input length around the common anchor so diff only shows real edits.
  const start = Math.max(0, lcs.startInB - lcs.startInA);
  const width = Math.min(240, aSlice.length);
  return { snippet: bSlice.slice(start, start + width), matchLen: lcs.len, matchStart: lcs.startInB };
}

export function matchQuoteText(rawText: string, corpus: CorpusBundle): QuickQuoteMatch {
  const nq = normWs(rawText);
  if (!nq) {
    return { status: 'empty', normalizedLength: 0, message: '输入为空' };
  }
  const exact = corpus.files.find((f) => normWs(f.text).includes(nq));
  if (exact) {
    return {
      status: 'hit',
      normalizedLength: nq.length,
      matchedFile: exact.file,
      matchedLawId: exact.lawId,
      matchedArticle: exact.article,
      matchedSha256: exact.sha256,
      message: `逐字命中锁定语料 ${exact.file}`,
    };
  }

  // Find best candidate locked file by bigram overlap (fast, typo-tolerant for locating reference).
  const nBig = bigrams(nq.slice(0, 400));
  let bestFile: CorpusFileEntry | undefined;
  let bestScore = 0;
  for (const f of corpus.files) {
    const fb = bigrams(normWs(f.text).slice(0, 2000));
    if (fb.size === 0 || nBig.size === 0) continue;
    let inter = 0;
    for (const g of nBig) if (fb.has(g)) inter += 1;
    const score = inter / nBig.size;
    if (score > bestScore) { bestScore = score; bestFile = f; }
  }

  if (!bestFile || bestScore < 0.08) {
    return {
      status: 'miss',
      normalizedLength: nq.length,
      message: `未在 ${corpus.files.length} 个锁定语料文件中命中，也未找到相近条文`,
    };
  }

  const normRef = normWs(bestFile.text);
  const win = pickReferenceWindow(normRef, nq);
  const status = win.matchLen >= Math.min(8, nq.length) ? 'partial-hit' : 'miss';
  return {
    status,
    normalizedLength: nq.length,
    matchedFile: bestFile.file,
    matchedLawId: bestFile.lawId,
    matchedArticle: bestFile.article,
    matchedSha256: bestFile.sha256,
    matchedSnippet: win.matchLen > 0 ? normRef.slice(win.matchStart, win.matchStart + win.matchLen) : undefined,
    referenceSnippet: win.snippet,
    message: status === 'partial-hit'
      ? `核心片段命中，但整句未逐字一致（含附加/改写文字），最接近 ${bestFile.file}`
      : `未逐字命中，最接近的锁定条文在 ${bestFile.file}`,
  };
}

export function extractQuoteCandidates(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const s = raw.trim();
    const ns = normWs(s);
    if (ns.length < 6 || ns.length > 400 || seen.has(ns)) return;
    if (found.length >= 20) return;
    seen.add(ns);
    found.push(s);
  };

  for (const m of text.matchAll(/「([^」]{6,400})」/g)) add(m[1]);
  for (const m of text.matchAll(/“([^”]{6,400})”/g)) add(m[1]);

  for (const seg of text.split(/[\n。；;！!？?]/)) {
    const s = seg.trim();
    if (!s || normWs(s).length < 10 || normWs(s).length > 400) continue;
    if (/第[0-9一二三四五六七八九十百零]+条/.test(s) && /(《[^》]+》|应当|不得|可以|期限|处罚|许可)/.test(s)) {
      add(s);
    }
  }
  return found;
}
