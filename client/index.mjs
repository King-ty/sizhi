#!/usr/bin/env node
import path from 'node:path';
import { runRemoteCli } from './index.ts';
export * from './index.ts';
import { parseGrant, terminalPrompt, withAccess } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!globalThis.__SIZHI_BUNDLED__ && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { args, grant } = parseGrant(process.argv.slice(2));
  withAccess({ grant, prompt: args.includes('--stdin') ? undefined : terminalPrompt() }, () => runRemoteCli(args)).then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(JSON.stringify(pendingDownload(e)?.toJSON() ?? { ok: false, error: e instanceof Error ? e.message : String(e) }) + '\n');
    process.exitCode = 2;
  });
}

export { fileURLToPath };
