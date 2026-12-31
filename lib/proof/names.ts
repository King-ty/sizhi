import type { DraftRule } from '../ir/types.ts';

// Use the same restricted identifier grammar as the pure template parser.
// Reserve every usable ID before assigning aliases, including later binders.
const reserved = new Set([
  'FactStatus', 'IO', 'Nat', 'Prop', 'SizhiModel', 'SizhiProof', 'Sort', 'Type', 'abbrev',
  'admit', 'as', 'at', 'attribute', 'axiom', 'break', 'builtin_initialize', 'by', 'calc',
  'catch', 'class', 'classical', 'coinductive', 'constant', 'continue', 'decide', 'declare_syntax_cat', 'decreasing_by',
  'def', 'deriving', 'do', 'else', 'end', 'example', 'export', 'extends', 'false',
  'finally', 'for', 'forall', 'from', 'fun', 'have', 'hiding', 'if', 'import',
  'in', 'include', 'inductive', 'infix', 'initialize', 'instance', 'let', 'letI', 'local',
  'macro', 'match', 'meta', 'mut', 'mutual', 'namespace', 'noncomputable', 'notation', 'omit',
  'opaque', 'open', 'partial', 'private', 'protected', 'renaming', 'return', 'section', 'set_option',
  'show', 'sorry', 'structure', 'suffices', 'syntax', 'termination_by', 'then', 'theorem', 'true',
  'try', 'universe', 'unless', 'unsafe', 'variable', 'where', 'while', 'with',
]);

export function templateIdentifier(name: string) {
  return /^[a-zA-Z][a-zA-Z0-9_']*$/u.test(name) && !reserved.has(name);
}

export type ProofVariable = { id: string; name: string; position: number };

export function proofVariables(rule: Pick<DraftRule, 'vars'>): ProofVariable[] {
  const taken = new Set(rule.vars.map(v => v.id));
  taken.add('draft');
  return rule.vars.map(({ id }, position) => {
    let name = id;
    if (!templateIdentifier(id) || id === 'draft') {
      name = 'sizhiVar' + (position + 1);
      while (taken.has(name)) name += '_';
      taken.add(name);
    }
    return { id, name, position };
  });
}
