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

export type TextSpan = { start: number; end: number };

/** Preserve original offsets, including surrogate pairs. Move by one code
 * unit after each hit so that overlapping occurrences are not lost. */
export function* excerptSpans(text: string, needle: string, span?: TextSpan): Generator<TextSpan> {
  if (!needle) return;
  if (span) {
    if (span.end <= text.length && normWs(text.slice(span.start, span.end)) === needle
      && normWs(text[span.start]) && normWs(text[span.end - 1])) yield span;
    return;
  }
  const normalized = normWs(text);
  let at = normalized.indexOf(needle);
  if (at < 0) return;
  const offsets = new Uint32Array(normalized.length);
  let k = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[\s\u3000\u00a0\u200b]/.test(text[i])) offsets[k++] = i;
  }
  while (at >= 0) {
    yield { start: offsets[at], end: offsets[at + needle.length - 1] + 1 };
    at = normalized.indexOf(needle, at + 1);
  }
}
