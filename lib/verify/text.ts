// Text normalization shared by statute quote and evidence anchor checks.
// Must stay byte-identical to scripts/build-model-data.mjs normWs.
export function normWs(s: string): string {
  return String(s).replace(/[\s\u3000\u00a0\u200b]+/g, '');
}
