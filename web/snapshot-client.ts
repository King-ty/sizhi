import { budget, exchange } from '../lib/proof/client.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { capture, replay } from '../lib/snapshot/run.ts';
import { encode, type Members, type SnapshotHost } from '../lib/snapshot/format.ts';
import { webProofHost } from './proof-host.ts';
import { webResources } from './versioned-resources.ts';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import type { SelfCheckReport } from '../lib/selfcheck/types.ts';

declare global {
  var __SIZHI_ARCHIVE_WORKER__: string | undefined;
}

function snapshotHost(): SnapshotHost {
  const build = globalThis.__SIZHI_PORTABLE__;
  if (!build) throw new Error('本版没有受信任的复算运行时。');
  const source = webResources();
  return { source, build, hash: sha256Hex, create: webProofHost(source).create };
}

async function codec<T>(message: unknown, signal: AbortSignal) {
  const code = globalThis.__SIZHI_ARCHIVE_WORKER__;
  if (!code) throw new Error('本版未包含快照组件。');
  return budget(120_000, signal, async inner => {
    const port = snapshotHost().create(encode(code));
    try {
      const result = await exchange(port, message, inner) as T & { error?: string };
      if (result.error) throw new Error(result.error);
      return result;
    } finally { port.close(); }
  });
}

export async function prepareSnapshot(text: string, expected: SelfCheckReport, includeCase: boolean,
  password: string | undefined, signal: AbortSignal) {
  // Optional proof progress is host-bound. As in the CLI, rebuild the ordinary
  // report and verify its case hash without exporting a continuation credential.
  const check = expected.keyFacts.dependence?.proofBatch ? { expectedHash: expected.reportHash } : { expected };
  const { files } = await capture(snapshotHost(), parseExactJson(text), { ...check, includeCase, signal });
  return codec<{ bytes: Uint8Array; hash: string }>({ type: 'save', files, password }, signal);
}

export async function readLocalSnapshot(data: File, receipt: string, password: string | undefined, signal: AbortSignal) {
  return codec<{ needsPassword: true } | { files: Members }>({
    type: 'read', bytes: new Uint8Array(await data.arrayBuffer()), receipt, password,
  }, signal);
}

export async function replayLocalSnapshot(files: Members, original: File | null, current: boolean, signal: AbortSignal) {
  const input = original ? parseExactJson(await original.text()) : undefined;
  return replay(snapshotHost(), files, { input, current, signal });
}
