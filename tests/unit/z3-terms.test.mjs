import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZ3SolveRequest, blockingClause, draftConclusionTerm, smtIntToTri, triToSmtInt } from '../../lib/z3/smt-term.ts';

test('Z3 term encoding maps tri domain and targets cleanly', () => {
  assert.equal(triToSmtInt('negated'), 0);
  assert.equal(smtIntToTri(2), 'established');
  assert.throws(() => smtIntToTri(5));
  const rule = {
    format: 'rule-sandbox-rule',
    id: 'r',
    title: 't',
    vars: [{ id: 'x', label: 'x', type: 'tri' }],
    when: [{ kind: 'var', name: 'x' }],
    unless: [],
    then: 'established',
    effectKind: 'permission',
  };
  assert.deepEqual(draftConclusionTerm(rule).k, 'if');
  const req = buildZ3SolveRequest(rule, [blockingClause(['x'], { x: 2 })], 'draft-yes');
  assert.equal(req.vars[0].lo, 0);
  assert.equal(req.vars[0].hi, 2);
  assert.ok(req.assertions.length >= 4);
});

import { generateZ3Bindings } from '../../lib/z3/generate.ts';

test('generateZ3Bindings loops with blocking clauses and converts tri codes', async () => {
  const rule = {
    format: 'rule-sandbox-rule', id: 'r', title: 't',
    vars: [{ id: 'x', label: 'x', type: 'tri' }],
    when: [{ kind: 'var', name: 'x' }], unless: [], then: 'established', effectKind: 'duty',
  };
  const seenReqs = [];
  let call = 0;
  const fakeSolve = async (req) => {
    seenReqs.push(req);
    call += 1;
    return call <= 2 ? { status: 'sat', values: { x: call === 1 ? 2 : 0 } } : { status: 'unsat' };
  };
  const out = await generateZ3Bindings(rule, fakeSolve, { target: 'draft-yes', count: 5 });
  assert.equal(out.bindings.length, 2);
  assert.equal(out.bindings[0].x, 'established');
  assert.equal(out.bindings[1].x, 'negated');
  assert.equal(out.exhausted, true);
  assert.equal(seenReqs[1].assertions.length > seenReqs[0].assertions.length, true);
});
