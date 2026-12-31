import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ResourceSource } from '../lib/bridge/resource-source.ts';
import type { ProofHost } from '../lib/proof/client.ts';
import type { Pins } from '../lib/proof/resources.ts';

declare global {
  var __SIZHI_PROOF_PINS__: Pins | undefined;
}

function devPins(): Pins {
  const file = fileURLToPath(new URL('../public/model-data/resource-hashes.json', import.meta.url));
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).hashes ?? {} : {};
}

// Adapt a standard postMessage worker at the Node boundary. Never put user input in this module.
const prelude = `
import { parentPort } from 'node:worker_threads';
globalThis.postMessage = value => parentPort.postMessage(value);
Object.defineProperty(globalThis, 'onmessage', {
  set(handler) { parentPort.on('message', data => handler({data})); }
});
`;

export function nodeProofHost(source: ResourceSource): ProofHost {
  return {
    source, pins: globalThis.__SIZHI_PROOF_PINS__ ?? devPins(),
    create: script => {
      const url = new URL('data:text/javascript;base64,' + Buffer.concat([Buffer.from(prelude), script]).toString('base64'));
      const worker = new Worker(url, { env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 192 } });
      let closed = false;
      return {
        post: input => worker.postMessage(input),
        idle: value => { if (value) worker.unref(); else worker.ref(); },
        listen: (resolve, fail) => {
          worker.on('message', resolve).on('error', fail).on('exit', fail);
          return () => { worker.off('message', resolve).off('error', fail).off('exit', fail); };
        },
        close() {
          if (!closed) {
            closed = true;
            void worker.terminate();
          }
        },
      };
    },
  };
}
