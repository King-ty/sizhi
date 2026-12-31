import type { Strategy } from '../proof/client.ts';
import type { FactPosition } from './types.ts';

export const firstBatch = 32;
// Signed receipts for large partial runs can exceed 128 KiB. Keep the same
// outer input bound as a local HTTP request, independently of group count.
export const receiptLimit = 32 * 1024 * 1024;
export type ProofMode = 'batch' | 'all';
export type ProofTaskStatus = 'proved' | 'unproved' | 'pending' | 'unsupported' | 'fault' | 'stopped' | 'skipped' | 'limit';
export interface ProofTask {
  varying: string[];
  kind: 'single' | 'joint';
  refs: FactPosition[];
  attempted: boolean;
  reused: boolean;
  status: ProofTaskStatus;
  reason: string;
}
export interface ProofBatch {
  mode: ProofMode;
  limit: number | null;
  attempted: number;
  reused: number;
  items: ProofTask[];
  counts: Record<ProofTaskStatus, number>;
  status: 'complete' | 'partial' | 'stopped' | 'invalid-resume';
  continuation?: string;
  issue?: string;
}

export type ProgressEvent = {
  phase: 'preparing' | 'checking' | 'finished';
  task: ProofTask;
  attempted: number;
  completed: number;
  scheduled: number;
};
export type ProgressListener = (event: ProgressEvent, skip: () => void) => void;

// No materials, input values, proof terms, or human identifiers in a receipt.
// Only authenticated host data may supply a previous strategy.
export interface Receipt {
  version: 1;
  context: string;
  index?: string;
  results: { group: string; digest: string; strategy: Strategy | null; shared: boolean }[];
}
export interface ReceiptStore {
  issue(receipt: Receipt): string;
  read(token: string): Receipt | undefined;
}

/** A tab can resume while it is open. Nothing goes to persistent browser storage. */
export function transientReceipts(): ReceiptStore {
  const records = new Map<string, Receipt>();
  return {
    issue(receipt) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
      if (records.size >= 32) records.delete(records.keys().next().value!);
      records.set(key, structuredClone(receipt));
      return key;
    },
    read: key => records.get(key),
  };
}

export function newBatch(mode: ProofMode): ProofBatch {
  return {
    mode, limit: mode === 'all' ? null : firstBatch, attempted: 0, reused: 0, status: 'complete', items: [],
    counts: { proved: 0, unproved: 0, pending: 0, unsupported: 0, fault: 0, stopped: 0, skipped: 0, limit: 0 },
  };
}

export function newTask(groups: { id: string; refs: FactPosition[] }[]): ProofTask {
  return {
    varying: groups.map(v => v.id), kind: groups.length > 1 ? 'joint' : 'single', refs: groups.flatMap(v => v.refs),
    attempted: false, reused: false, status: 'pending', reason: '尚未尝试。',
  };
}
