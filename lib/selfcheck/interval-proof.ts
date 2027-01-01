import type { IntervalProof, ModelSpec } from '../bridge/types.ts';
import { canonicalJson, sha256Hex } from './sha256.ts';

// A certificate describes a universally quantified slot with all other
// arguments held fixed. Reusing a receipt after changing its cuts is unsafe.
export function intervalSignature(model: ModelSpec, upstream: string, proof: Omit<IntervalProof, 'signature'>) {
  const { id, params, result } = model;
  return sha256Hex(canonicalJson({ format: 'sizhi-interval-v1', upstream, id, params, result, proof }));
}

export function intervalDomain(model: ModelSpec, index: number) {
  const p = model.params[index];
  if (!p || !['tri', 'bool'].includes(model.result.kind) || p.allowedNumbers?.length || p.unitSource?.inputRule
    || p.unitStatus || !p.unit || p.originalType !== p.typeLabel) return;
  if (p.kind === 'option-int' && p.typeLabel === 'Option Nat') return 'Nat';
  if (p.kind === 'int' && (p.typeLabel === 'Nat' || p.typeLabel === 'Int')) return p.typeLabel;
}

export function checkedIntervalProof(model: ModelSpec, index: number, upstream: string) {
  const receipt = model.intervalProofs?.find(p => p.argIndex === index);
  if (!upstream || !receipt || !intervalDomain(model, index)) return;
  const { signature, ...proof } = receipt;
  if (intervalSignature(model, upstream, proof) !== signature) return;
  return receipt;
}
