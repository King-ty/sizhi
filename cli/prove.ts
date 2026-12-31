import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import type { BridgeOptions } from './contracts.ts';
import type { ProofRequest } from '../lib/proof/compile.ts';
import type { RunOptions } from '../lib/proof/run.ts';
import fs from 'node:fs/promises';
import { readWorkspace } from './collide.ts';
import { getNodeWasmBridge, loadNodeCorpusResolverAsync, resolveNodeResourceSource } from './node-runtime.ts';
import { nodeProofHost } from '../adapters/node-proof.ts';
import { accessFailure } from '../adapters/node-network.ts';
import { workspaceTargets } from '../lib/collide/workspace.ts';
import { resolveReportArticle } from '../lib/collide/report-sources.ts';
import { leanTemplate } from '../lib/proof/terms.ts';
import { recomputeProof, replayProof, requireProofVersion, runProof } from '../lib/proof/run.ts';
import { renderProof } from '../lib/proof/report.ts';

const usage = [
  'sizhi prove <workspace.json> | --stdin [--strict-equivalence] [--known-nat] [--lean draft.lean]',
  'sizhi prove <workspace.json> --template',
  'sizhi prove --replay <report.json>',
  'sizhi prove --recompute <v1-report.json>  重新检查旧版输入，输出新的 v2 报告',
  '可选 --z3 --limit 1..20000 --timeout-ms 1..180000 --offline --markdown',
  '数值变量须以 --known-nat 确认全部取已知非负整数。默认输出可重放 JSON。',
  '退出码 0 已证明，1 有实算反例，2 输入错误或已取消，3 未证明。',
].join('\n');

async function read(file: string) {
  try { return await fs.readFile(file, 'utf8'); }
  catch { throw new Error('无法读取指定输入。'); }
}

export async function runProofCli(args: string[], bridgeOpts: BridgeOptions) {
  if (args.includes('--help')) { process.stdout.write(usage + '\n'); return 0; }
  let recompute = false;
  let input, strict, knownNat, source, replay, template, markdown, z3, limit, timeoutMs;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--strict-equivalence') strict = true;
    else if (a === '--known-nat') knownNat = true;
    else if (a === '--template') template = true;
    else if (a === '--markdown') markdown = true;
    else if (a === '--z3') z3 = true;
    else if (a === '--limit') limit = Number(args[++i]);
    else if (a === '--timeout-ms') timeoutMs = Number(args[++i]);
    else if (a === '--lean' && args[i+1]) source = args[++i];
    else if ((a === '--replay' || a === '--recompute') && args[i+1] && !replay) {
      recompute = a === '--recompute';
      replay = args[++i];
    }
    else if (!input && (!a.startsWith('-') || a === '--stdin')) input = a;
    else throw new Error(usage);
  }
  if (replay ? (input || strict || knownNat || source || template) : (!input || (template && source))) throw new Error(usage);
  let previous;
  let request: ProofRequest | undefined;
  if (replay) {
    previous = parseExactJson(await read(replay), '请提供有效的证明报告 JSON。');
    requireProofVersion(previous, recompute ? 1 : undefined);
  } else {
    if (!input) throw new Error(usage);
    const snapshot = await readWorkspace(input);
    if (template) { process.stdout.write(leanTemplate(snapshot.rule) + '\n'); return 0; }
    request = {
      rule: snapshot.rule, targets: workspaceTargets(snapshot), mode: strict ? 'strict-equivalence' : 'both-opposite',
      knownNat: !!knownNat, lean: source ? await read(source) : undefined,
    };
  }
  const resources = resolveNodeResourceSource(undefined, bridgeOpts);
  const bridge = await getNodeWasmBridge(undefined, { resources });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  let corpus;
  try {
    const opts: RunOptions = {
      bridge, logicEval: bridge.logicEval(), host: nodeProofHost(resources), signal: controller.signal,
      z3, limit, timeoutMs, yieldControl: () => new Promise(resolve => setImmediate(resolve)),
      article: async (spec, commit) => {
        corpus ??= loadNodeCorpusResolverAsync(resources);
        return resolveReportArticle(spec, await corpus, commit);
      },
    };
    const report = request ? await runProof(request, opts)
      : recompute ? await recomputeProof(previous, opts) : await replayProof(previous, opts);
    if (accessFailure()) throw accessFailure();
    process.stdout.write(markdown ? renderProof(report) : JSON.stringify(report) + '\n');
    if (report.cancelled) return 2;
    return report.kernel.status === 'proved' ? 0 : report.search?.conflictCount ? 1 : 3;
  } finally { process.off('SIGINT', cancel); }
}
