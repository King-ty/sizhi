import { checkContainer, packSnapshot, openSnapshot, protect } from '../lib/snapshot/archive.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import type { Members } from '../lib/snapshot/format.ts';

type Operation = { type: 'save'; files: Members; password?: string } |
  { type: 'read'; bytes: Uint8Array; receipt: string; password?: string };

globalThis.onmessage = async (event: MessageEvent<Operation>) => {
  try {
    const msg = event.data;
    if (msg.type === 'save') {
      const bytes = await protect(packSnapshot(msg.files), msg.password);
      postMessage({ bytes, hash: sha256Hex(bytes) });
    } else if (checkContainer(msg.bytes, msg.receipt) && !msg.password) {
      postMessage({ needsPassword: true });
    } else {
      postMessage({ files: await openSnapshot(msg.bytes, msg.receipt, msg.password) });
    }
  } catch (e) { postMessage({ error: e instanceof Error ? e.message : '无法处理快照。' }); }
};
