// Deterministic CJK bigram + ASCII word tokenizer (pure TS, shared by build-time index and runtime query).
import { normalizeArticleNumbers } from './normalize.ts';

export function bigramTokens(text: string): string[] {
  const s = normalizeArticleNumbers(String(text ?? '')).toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (t: string) => {
    if (t && !seen.has(t)) {
      seen.add(t);
      tokens.push(t);
    }
  };
  let run: string[] = [];
  let word = '';
  const flushRun = () => {
    if (run.length === 1) push(run[0]);
    for (let i = 0; i + 1 < run.length; i++) push(run[i] + run[i + 1]);
    run = [];
  };
  const flushWord = () => {
    if (word) push(word);
    word = '';
  };
  for (const ch of s) {
    if (ch >= '\u3400' && ch <= '\u9fff') {
      flushWord();
      run.push(ch);
    } else {
      flushRun();
      if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) word += ch;
      else flushWord();
    }
  }
  flushRun();
  flushWord();
  return tokens;
}

export function ftsMatchExpressionFromQuery(query: string): string {
  const toks = bigramTokens(query).filter((t) => Array.from(t).length >= 2);
  return toks.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
}
