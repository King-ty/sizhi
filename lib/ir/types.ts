export type Tri = 'established' | 'negated' | 'undetermined';

export type UnitTag = 'none' | 'yuan' | 'fen' | 'day' | 'hour' | 'workday' | 'month' | 'year';

export type ScalarType = 'tri' | 'int';

export interface VarDecl {
  id: string;
  label: string;
  type: ScalarType;
  unit?: UnitTag;
}

export type CompareOp = '<=' | '<' | '>=' | '>' | '==';

export type Expr =
  | { kind: 'const'; value: Tri }
  | { kind: 'int'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'not'; arg: Expr }
  | { kind: 'and'; args: Expr[] }
  | { kind: 'or'; args: Expr[] }
  | { kind: 'implies'; left: Expr; right: Expr }
  | { kind: 'cmp'; op: CompareOp; left: Expr; right: Expr };

export type EffectKind = 'duty' | 'prohibition' | 'permission' | 'penalty';

export interface DraftRule {
  format: 'rule-sandbox-rule';
  id: string;
  title: string;
  vars: VarDecl[];
  when: Expr[];
  unless: Expr[];
  /** Optional editable DAG. when/unless must match its projection on every boundary. */
  conditionGraph?: import('./condition-graph.ts').ConditionGraph;
  then: Tri;
  /** Legacy rules omit both remaining branches. A new rule must specify both. */
  else?: Tri;
  exception?: Tri;
  effectKind: EffectKind;
  sourceNote?: string;
}

export type VarValue = Tri | number;
export type Binding = Record<string, VarValue>;

export interface RuleOutcome {
  applies: Tri;
  conclusion: Tri;
}
