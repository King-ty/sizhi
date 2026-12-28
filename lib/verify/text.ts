// Text normalization shared by statute quote and evidence anchor checks.
// Must stay byte-identical to scripts/build-model-data.mjs normWs.
export function normWs(s: string): string {
  return String(s).replace(/[\s\u3000\u00a0\u200b]+/g, '');
}

/** Map a normalized hit back to a half-open range in the original UTF-16 text. */
export function findNormalizedSpan(text: string, needle: string): { start: number; end: number } | null {
  const at = normWs(text).indexOf(needle);
  if (at < 0 || !needle) return null;
  let count = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    if (/[\s\u3000\u00a0\u200b]/.test(text[i])) continue;
    if (count === at) start = i;
    if (++count === at + needle.length) return { start, end: i + 1 };
  }
  return null;
}
