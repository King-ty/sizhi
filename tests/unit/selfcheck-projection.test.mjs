import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { startSizhiServe } from '../../cli/serve.mjs';
import { createVerifierMcpServer } from '../../cli/mcp-server.mjs';
import { formatDiagnosticText } from '../../lib/selfcheck/diagnostic.ts';

function fixture(name) {
  return JSON.parse(fs.readFileSync(new URL(`../../skills/legal-verifier/examples/${name}.json`, import.meta.url), 'utf8'));
}

function alternatives() {
  const claims = ['A', 'B'].map(id => ({
    id, modelId: 'CnLaw.Semantics.Counterterrorism.PlacementEducation.decisionSupervisionDuty',
    args: ['established'], expectedConclusion: 'established',
    evidence: [{ argIndex: 0, materialId: 'r', excerpt: `虚构记录${id}的主体已核对` }],
  }));
  return { claims, conclusion: 'established', logic: { op: 'or', args: claims.map(c => ({ op: 'var', id: c.id })) },
    caseMaterials: [{ id: 'r', text: claims.map(c => c.evidence[0].excerpt).join('。') }] };
}

test('MCP 结构化投影可重建全部诊断，显式完整报告保留原字段，失败状态不变', async t => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createVerifierMcpServer('wasm');
  const client = new Client({ name: 'report-consumer', version: '1' });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const send = args => client.callTool({ name: 'legal_selfcheck', arguments: args });
  for (const [label, request] of [
    ['pass', fixture('selfcheck.example')], ['rejected', fixture('selfcheck.reject.example')],
    ['elimination', fixture('selfcheck.elimination.example')], ['joint', alternatives()],
  ]) {
    const legacy = await send({ request, reportView: 'full' });
    const compact = await send({ request, includeTextDiagnostic: false });
    const explicit = await send({ request, includeTextDiagnostic: true });
    assert.ok(!legacy.isError && !compact.isError);
    assert.deepEqual(legacy, explicit);
    const report = JSON.parse(legacy.content[0].text);
    const data = JSON.parse(compact.content[0].text);
    assert.equal(report.overall, label === 'rejected' ? 'rejected' : 'pass');
    if (label === 'joint') assert.deepEqual(data.keyFacts.joint.requireOneOf, [['f1', 'f2']]);
    assert.equal('textDiagnostic' in data, false);
    assert.ok(data.reportHash && data.reportHash === report.reportHash);
    assert.deepEqual({ ...data, textDiagnostic: formatDiagnosticText(data) }, report);
    const bytes = item => Buffer.byteLength(item.content[0].text, 'utf8');
    assert.ok(bytes(compact) < bytes(legacy));
    t.diagnostic(`${label} 报告 JSON UTF-8 字节 ${bytes(legacy)} → ${bytes(compact)}`);
  }
  const broken = await send({ request: {}, includeTextDiagnostic: false });
  assert.equal(broken.isError, true);
  assert.ok(!('overall' in JSON.parse(broken.content[0].text)));
  assert.equal((await send({ request: {}, includeTextDiagnostic: 'false' })).isError, true);
});

test('本地 HTTP 包装请求使用同一个投影，直接提交原包仍返回诊断', async t => {
  const server = await startSizhiServe({ port: 0 });
  t.after(() => server.close());
  const send = async payload => {
    const res = await fetch(server.url + '/api/selfcheck', { method: 'POST', body: JSON.stringify(payload),
      headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' } });
    assert.equal(res.status, 200);
    return res.json();
  };
  const request = fixture('selfcheck.reject.example');
  const direct = await send(request);
  const compact = await send({ request, includeTextDiagnostic: false });
  assert.equal(direct.overall, 'rejected');
  assert.ok(!('textDiagnostic' in compact));
  assert.deepEqual({ ...compact, textDiagnostic: formatDiagnosticText(compact) }, direct);
});
