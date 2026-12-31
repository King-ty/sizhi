import type { SelfCheckReport } from '../selfcheck/types.ts';
import { canonicalJson } from '../selfcheck/sha256.ts';
import { budget } from '../proof/client.ts';
import {
  type Members, type Origin, type SnapshotManifest, type SnapshotHost, type ReplayHost, assetPath, encode, digest,
  maxExpandedBytes, maxFiles, maxJsonBytes, readSnapshot, summary, verifyAsset, verifyOrigin,
} from './format.ts';

interface Limits { signal?: AbortSignal; timeoutMs?: number }

async function calculate(host: ReplayHost, input: unknown, runtime: { origin: Origin; program: Uint8Array },
  archived: Members | undefined, limits: Limits) {
  const { origin, program } = runtime;
  verifyOrigin(origin, program, host);
  const read = new Map<string, Uint8Array>();
  let size = 0;
  return budget(limits.timeoutMs ?? 120_000, limits.signal ?? new AbortController().signal, async signal => {
    const worker = host.create(program);
    let off: (() => void) | undefined;
    const close = () => worker.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      const report = await new Promise<SelfCheckReport>((resolve, reject) => {
        const stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        const fail = () => reject(new Error('隔离复算失败，未取得完整报告。请核对输入、运行环境和资源。'));
        const handle = async (message: unknown) => {
          const m = message as { type: string; id: number; file: string; report: SelfCheckReport };
          if (m.type === 'result') { resolve(m.report); return; }
          if (m.type !== 'load' || !Number.isSafeInteger(m.id) || !Object.hasOwn(origin.files, m.file)) return fail();
          const name = assetPath(m.file);
          let bytes = read.get(name);
          if (!bytes) {
            bytes = archived ? archived.get(name) : await host.source.readBytes(name);
            if (!bytes) throw new Error(`复算缺少运行分包 ${name}。`);
            verifyAsset(name, bytes, origin, host);
            size += bytes.byteLength;
            if (size > maxExpandedBytes || read.size >= maxFiles) throw new Error('快照资源大小或数量超过限制。');
            read.set(name, bytes);
          }
          signal.throwIfAborted();
          worker.post({ type: 'asset', id: m.id, bytes: new Uint8Array(bytes) });
        };
        const done = worker.listen(msg => { void handle(msg).catch(reject); }, fail);
        off = () => { done(); signal.removeEventListener('abort', stop); };
        worker.post({ type: 'run', input });
      });
      if (report.format !== 'sizhi-selfcheck' || report.upstreamCommit !== origin.upstreamCommit
        || (archived && archived.size !== read.size)) throw new Error('复算版本或实际依赖与归档不相符。');
      return { report, read };
    } finally {
      signal.removeEventListener('abort', close);
      off?.();
      worker.close();
    }
  });
}

function asJson(data: unknown) {
  const bytes = encode(canonicalJson(data));
  if (bytes.length > maxJsonBytes) throw new Error('单份论据包或报告不能超过 32 MiB。');
  return bytes;
}

export async function capture(host: SnapshotHost, input: unknown, options: Limits & {
  includeCase?: boolean; expected?: SelfCheckReport; expectedHash?: string;
} = {}) {
  const raw = asJson(input);
  const { origin } = host.build;
  const program = encode(host.build.program);
  const { report, read } = await calculate(host, input, { program, origin }, undefined, options);
  if ((options.expected && digest(options.expected) !== digest(report)) ||
    (options.expectedHash && options.expectedHash !== report.reportHash)) throw new Error('本次重算与提供的原报告不一致，未生成快照。');
  const manifest: SnapshotManifest = {
    format: 'sizhi-selfcheck-snapshot', version: 1, scope: options.includeCase ? 'full' : 'environment',
    origin: digest(origin), assets: [...read.keys()].sort(), inputDigest: host.hash(raw), ...summary(report),
  };
  const files: Members = new Map([
    ['snapshot.json', asJson(manifest)], ['origin.json', asJson(origin)], ['runtime.mjs', program],
  ]);
  for (const name of manifest.assets) files.set('resources/' + name, read.get(name)!);
  if (options.includeCase) {
    files.set('case/input.json', raw);
    files.set('case/report.json', asJson(report));
  }
  return { files, manifest };
}

export interface ReplayOptions extends Limits { input?: unknown; current?: boolean }

function hasCurrent(host: ReplayHost): host is SnapshotHost {
  return 'origin' in host.build && 'program' in host.build;
}

export async function replay(host: ReplayHost, files: Members, options: ReplayOptions = {}) {
  const snapshot = readSnapshot(files, host);
  const { manifest, origin, program, assets } = snapshot;
  const input = options.input === undefined ? snapshot.input : options.input;
  if (input === undefined) throw new Error('环境快照不含案件材料。请补入原始论据包。');
  if (digest(input) !== manifest.inputDigest) throw new Error('论据包摘要与原输入不符，未执行。');
  const { report } = await calculate(host, input, { program, origin }, assets, options);
  const actual = summary(report);
  const changes = (Object.keys(actual) as (keyof typeof actual)[]).filter(key => actual[key] !== manifest[key]);
  if (changes.length) throw new Error(`断网复算不一致。差异字段 ${changes.join('、')}。`);
  const base = { matching: true, scope: manifest.scope, assets: assets.size, applicationVersion: origin.applicationVersion,
    upstreamCommit: origin.upstreamCommit, report, ...actual };
  if (!options.current) return base;
  if (!hasCurrent(host)) throw new Error('当前宿主只支持用快照原环境复算。');
  const fresh = await calculate(host, input, { origin: host.build.origin, program: encode(host.build.program) }, undefined, options);
  const checked = summary(fresh.report);
  const changed = (Object.keys(actual) as (keyof typeof actual)[]).filter(k => checked[k] !== actual[k]);
  const environmentChanged: string[] = (['applicationVersion', 'upstreamCommit', 'program'] as const)
    .filter(field => host.build.origin[field] !== origin[field]);
  if (digest(origin.files) !== digest(host.build.origin.files)) environmentChanged.push('files');
  return { ...base, current: {
    environmentChanged,
    matching: !changed.length, changed, applicationVersion: host.build.origin.applicationVersion,
    upstreamCommit: host.build.origin.upstreamCommit, report: fresh.report, ...checked,
  } };
}
