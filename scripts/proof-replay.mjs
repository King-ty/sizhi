import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { openKernel, budget } from '../lib/proof/client.ts';
import { loadIndex } from '../lib/proof/resources.ts';

/**
 * @param {import('../lib/proof/client.ts').ProofHost} host
 * @param {import('../lib/proof/packs.ts').Manifest} manifest
 * @param {string} dir
 * @param {string[]} rows
 * @param {boolean[]} expected
 * @param {string[]} labels
 * @param {number[]} parts
 */
export async function replayChecks(host, manifest, dir, rows, expected, labels, parts) {
  const queries = path.join(dir, 'check.ndjson');
  const runtime = path.join(dir, 'KernelHarness');
  let verified = 0;
  for (const [pack, info] of manifest.shards.entries()) {
    const first = manifest.models.find(m => m[2] === pack);
    assert(first);
    const index = await loadIndex(host.source, host.pins, manifest.upstreamCommit, [first[0]]);
    assert.deepEqual(index.packs?.shards, [info]);
    const file = path.join(dir, 'ModelPack' + String(pack).padStart(3, '0') + '.ndjson');
    const ids = parts.map((p,i) => p === pack ? i : -1).filter(i => i >= 0);
    fs.writeFileSync(queries, ids.map(i => rows[i]).join('\n') + (ids.length ? '\n' : ''));
    const native = execFileSync(runtime, [file, queries], { maxBuffer: 8 << 20, encoding: 'utf8', timeout: 180000 });
    const lines = native.trim() ? native.trim().split('\n') : [];
    assert.equal(lines.length, ids.length);
    for (const [n, result] of lines.entries()) {
      const i = ids[n];
      assert.notEqual(result, 'invalid', labels[i]);
      assert.equal(result !== 'unsolved', expected[i], labels[i]);
    }
    await budget(180000, new AbortController().signal, async signal => {
      const client = await openKernel(host, index, signal);
      try {
        for (const [n, i] of ids.entries()) {
          const result = await client.check(JSON.parse(rows[i]), signal);
          assert.equal(result ?? 'unsolved', lines[n], labels[i]);
        }
        console.log('[proof] 分包 ' + pack + ' 两端一致 ' + ids.length + '，堆大小 ' + client.heap);
      } finally { client.close(); }
    });
    if (!pack) rejectForged(dir, runtime, file, queries);
    verified += ids.length;
  }
  assert.equal(verified, rows.length);
}

/** @param {string} dir @param {string} runtime @param {string} file @param {string} queries */
function rejectForged(dir, runtime, file, queries) {
  const data = fs.readFileSync(file, 'utf8');
  const forged = path.join(dir, 'reject.ndjson');
  const invalid = [
    data.replace('"str":"propext"', '"str":"Injected"'),
    data.replace(/^\{"thm":.*$/m, line => {
      const item = JSON.parse(line);
      item.thm.value = item.thm.type;
      return JSON.stringify(item);
    }),
  ];
  try {
    for (const bad of invalid) {
      assert.notEqual(bad, data);
      fs.writeFileSync(forged, bad);
      const rejected = spawnSync(runtime, [forged, queries], { encoding: 'utf8', timeout: 60000 });
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr + rejected.stdout, /unapproved axiom|kernel rejected declaration/);
    }
  } finally { fs.rmSync(forged, {force:true}); }
  console.log('[proof] 已拒绝额外公理和伪造的证明项。');
}

/** Check several actual model bindings in one projected environment.
 * @param {import('../lib/proof/client.ts').ProofHost} host
 * @param {string} upstream
 * @param {Map<number, {id:string, goal:import('../lib/proof/terms.ts').Goal}>} samples
 */
export async function replayCombination(host, upstream, samples) {
  const probes = Array.from(samples.values()).slice(0, 3);
  if (probes.length < 3) return;
  const index = await loadIndex(host.source, host.pins, upstream, probes.map(p => p.id));
  assert.equal(index.packs?.slots?.length, probes.length);
  await budget(180000, new AbortController().signal, async signal => {
    const client = await openKernel(host, index, signal);
    try {
      for (const { goal, id } of probes) assert.ok(await client.check(goal, signal), id);
      console.log('[proof] 跨包按依赖重放通过，分包数 ' + probes.length + '，堆大小 ' + client.heap);
    } finally { client.close(); }
  });
}
