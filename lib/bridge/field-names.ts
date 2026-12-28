// Suggestions are diagnostics only. Exact field names always take precedence.
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const prev = row[j];
      row[j] = Math.min(row[j - 1] + 1, prev + 1, diagonal + Number(a[i - 1] !== b[j - 1]));
      diagonal = prev;
    }
  }
  return row[b.length];
}

export function unknownField(key: string, allowed: readonly string[]): string {
  const options = key.length > 100 ? [] : allowed
    .filter(k => Math.abs(k.length - key.length) <= 2)
    .map(k => ({ k, d: distance(key, k) })).sort((a, b) => a.d - b.d);
  const best = options[0]?.d;
  const hint = best <= 2 ? options.filter(o => o.d === best).map(o => o.k).slice(0, 4) : [];
  return `未知字段 ${key.slice(0, 100)}${hint.length ? `，请核对是否为 ${hint.join(' 或 ')}` : ''}`;
}

export function extraField(obj: object, allowed: readonly string[]): string | null {
  const key = Object.keys(obj).find(k => !allowed.includes(k));
  return key === undefined ? null : unknownField(key, allowed);
}

export function checkFields(obj: object, allowed: readonly string[], path: string): void {
  const problem = extraField(obj, allowed);
  if (problem) throw new Error(`${path} ${problem}`);
}
