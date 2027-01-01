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

/** Request-owned text. No normalized copy for an explicitly located excerpt,
 * and no offset table until the first match. */
export function indexText(text: string) {
  let normalized: string | undefined;
  let offsets: Uint32Array | undefined;
  function* spans(needle: string, span?: TextSpan): Generator<TextSpan> {
    if (!needle) return;
    if (span) {
      if (span.end <= text.length && normWs(text.slice(span.start, span.end)) === needle
        && normWs(text[span.start]) && normWs(text[span.end - 1])) yield span;
      return;
    }
    normalized ??= normWs(text);
    let at = normalized.indexOf(needle);
    if (at < 0) return;
    if (!offsets && normalized.length !== text.length) {
      offsets = new Uint32Array(normalized.length);
      let k = 0;
      for (let i = 0; i < text.length; i++) {
        if (!/[\s\u3000\u00a0\u200b]/.test(text[i])) offsets[k++] = i;
      }
    }
    while (at >= 0) {
      yield offsets ? { start: offsets[at], end: offsets[at + needle.length - 1] + 1 }
        : { start: at, end: at + needle.length };
      // Include overlapping occurrences.
      at = normalized.indexOf(needle, at + 1);
    }
  }
  return { text, spans };
}

export type TextIndex = ReturnType<typeof indexText>;
export const excerptSpans = (source: string | TextIndex, needle: string, span?: TextSpan) =>
  (typeof source === 'string' ? indexText(source) : source).spans(needle, span);
