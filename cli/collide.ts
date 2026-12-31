import type { BridgeOptions } from './contracts.ts';
import fs from 'node:fs/promises';
import { accessFailure } from '../adapters/node-network.ts';
import { getNodeWasmBridge, loadNodeCorpusResolverAsync, resolveNodeResourceSource } from './node-runtime.ts';
import { parseBackupJson, workspaceTargets } from '../lib/collide/workspace.ts';
import { planRuleBindings } from '../lib/collide/candidates.ts';
import { runTargetSet } from '../lib/collide/multi.ts';
import { multiReport, renderMultiReport } from '../lib/collide/multi-report.ts';
import { resolveReportArticle } from '../lib/collide/report-sources.ts';

const usage = 'sizhi collide <workspace.json> | --stdin [--strict-equivalence] [--limit 1..20000] [--markdown] [--offline]';

export async function readWorkspace(input: string) {
  let text = '';
  if (input === '--stdin') {
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) text += chunk;
  } else {
    try { text = await fs.readFile(input, 'utf8'); }
    catch { throw new Error('无法读取指定的草案文件。'); }
  }
  return parseBackupJson(text);
}

export async function runCollideCli(argv: string[], bridgeOpts: BridgeOptions) {
  if (argv.includes('--help')) { process.stdout.write(usage + '\n'); return 0; }
  let input, strict = false, limit = 20000, markdown = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--limit') limit = Number(argv[++i]);
    else if (arg === '--strict-equivalence') strict = true;
    else if (arg === '--markdown') markdown = true;
    else if (!input && (!arg.startsWith('-') || arg === '--stdin')) input = arg;
    else throw new Error(usage);
  }
  if (!input || !Number.isSafeInteger(limit) || limit < 1 || limit > 20000) throw new Error(usage);
  const snapshot = await readWorkspace(input);
  const targets = workspaceTargets(snapshot);
  const candidates = planRuleBindings(snapshot.rule, limit);
  const resources = resolveNodeResourceSource(undefined, bridgeOpts);
  const bridge = await getNodeWasmBridge(undefined, { resources });
  let cancelled = false, corpus;
  const cancel = () => { cancelled = true; };
  process.once('SIGINT', cancel);
  try {
    const result = await runTargetSet(snapshot.rule, targets, bridge, bridge.logicEval(), candidates,
      strict ? 'strict-equivalence' : 'both-opposite', {
        shouldCancel: () => cancelled || !!accessFailure(), isExhaustive: candidates.exhaustive, simplify: true,
        yieldControl: () => new Promise(resolve => setImmediate(resolve)),
        article: async (spec, commit) => {
          corpus ??= loadNodeCorpusResolverAsync(resources);
          return resolveReportArticle(spec, await corpus, commit);
        },
      });
    const report = multiReport(result, candidates.exhaustive ? '三值全域' : `边界样本，预算 ${limit} 组`, false);
    process.stdout.write(markdown ? renderMultiReport(report) : JSON.stringify(report) + '\n');
    if (accessFailure()) throw accessFailure();
    if (result.cancelled || result.nodes.some(n => n.summary.validCount !== result.plannedCount)
      || (result.root && result.root.validCount !== result.plannedCount)) return 2;
    return result.conflictCount ? 1 : 0;
  } finally { process.off('SIGINT', cancel); }
}
