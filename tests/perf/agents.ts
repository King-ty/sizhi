import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { SelfCheckReport } from '../../lib/selfcheck/types.ts';
import { elapsed, reading } from './target.ts';

export async function agents() {
  const { metrics, facts } = reading();
  const inputs = ['selfcheck.example.json', 'selfcheck.reject.example.json']
    .map(file => path.resolve(import.meta.dirname, '../../skills/legal-verifier/examples', file));
  const batch = Array.from({ length: 8 }, (_, i) => inputs[i % 2]);
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'sizhi-sample-'));
  const env: Record<string, string> = {
    HOME: probe, USERPROFILE: probe, SIZHI_OFFLINE: '1', SIZHI_PROBE_DIR: probe,
    SIZHI_CACHE_DIR: path.join(probe, 'cache'), SIZHI_CONFIG_DIR: path.join(probe, 'config'),
  };
  for (const name of ['PATH', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const launch = ['--no-warnings', '--expose-gc', '--experimental-strip-types',
    '--import', new URL('usage.ts', import.meta.url).href, 'cli/sizhi.mjs'];
  function usage() {
    const file = path.join(probe, 'usage.json');
    const result: { peak: number; rss: number; start: number; retained: number } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.unlinkSync(file);
    return result;
  }
  function cli(key: string, args: string[], expected: number) {
    const start = performance.now();
    const child = spawnSync(process.execPath, [...launch, ...args],
      { env, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
    metrics[key + '.ms'] = elapsed(start);
    assert.equal(child.status, expected, `CLI 退出码异常 ${key}`);
    metrics[key + '.peakBytes'] = usage().peak;
    metrics[key + '.bytes'] = child.stdout.length;
    return child.stdout.toString('utf8');
  }

  const times: number[] = [];
  async function resident(count: number, singles: SelfCheckReport[]) {
    const client = new Client({ name: 'sizhi-perf', version: '1' });
    const requests = inputs.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
    const start = performance.now();
    const transport = new StdioClientTransport({ command: process.execPath, args: [...launch, 'mcp'], env, stderr: 'ignore' });
    try {
      await client.connect(transport);
      metrics['mcp.startMs'] = elapsed(start);
      const began = performance.now();
      let bytes = 0;
      for (let i = 0; i < count; i++) {
        const at = performance.now();
        const result = await client.callTool({ name: 'legal_selfcheck',
          arguments: { request: requests[i % 2], includeTextDiagnostic: false } });
        const ms = elapsed(at);
        assert.ok(!result.isError && Array.isArray(result.content));
        const text: string = result.content[0].text;
        const { textDiagnostic: _text, ...expected } = singles[i % 2];
        assert.deepEqual(JSON.parse(text), expected);
        bytes += Buffer.byteLength(text);
        if (count === 8) times.push(ms);
      }
      metrics['mcp.batchMs'] = elapsed(began);
      metrics['mcp.bytes'] = bytes;
    } finally { await client.close(); }
    return usage();
  }

  try {
    cli('start', ['--help'], 0);
    const singles: SelfCheckReport[] = inputs.map((file, i) =>
      JSON.parse(cli(i ? 'reject' : 'pass', ['selfcheck', file, '--compact', '--offline'], i)));
    assert.deepEqual(singles.map(r => r.overall), ['pass', 'rejected']);
    const result: { results: { report: SelfCheckReport }[] } = JSON.parse(
      cli('batch', ['selfcheck', ...batch, '--compact', '--offline'], 1));
    assert.deepEqual(result.results.map(r => r.report), batch.map((_, i) => singles[i % 2]));
    // Both processes have warmed the same two inputs. Compare retained heap
    // and external memory after GC, separately from the process high-water mark.
    const warm = await resident(2, singles);
    const long = await resident(8, singles);
    metrics['mcp.peakBytes'] = long.peak;
    metrics['mcp.warmBytes'] = warm.retained;
    metrics['mcp.longBytes'] = long.retained;
    metrics['mcp.growthBytes'] = Math.max(0, long.retained - warm.retained);
    metrics['mcp.warmMs'] = times.slice(1).sort((a, b) => a - b)[3];
    metrics.identical = result.results.length + times.length;
    facts.reports = singles.map(r => r.overall).join('/');
    return { metrics, facts, series: { callsMs: times } };
  } finally { fs.rmSync(probe, { recursive: true, force: true }); }
}
