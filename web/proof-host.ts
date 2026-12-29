import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { ProofHost } from '../lib/proof/client.ts';

export function webProofHost(source: ResourceSource): ProofHost {
  return {
    source, pins: globalThis.__SIZHI_PROOF_PINS__ ?? {},
    create: script => {
      const url = URL.createObjectURL(new Blob([script as Uint8Array<ArrayBuffer>], { type: 'text/javascript' }));
      let worker: Worker;
      try { worker = new Worker(url, { type: 'module' }); }
      catch (e) { URL.revokeObjectURL(url); throw e; }
      return {
        post: input => worker.postMessage(input),
        listen: (resolve, fail) => {
          worker.onmessage = e => resolve(e.data);
          worker.onerror = worker.onmessageerror = fail;
          return () => { worker.onmessage = worker.onerror = worker.onmessageerror = null; };
        },
        close() { worker.terminate(); URL.revokeObjectURL(url); },
      };
    },
  };
}
