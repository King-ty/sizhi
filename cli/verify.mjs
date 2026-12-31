#!/usr/bin/env node
import { runVerifyCli } from './verify.ts';
export * from './verify.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { parseGrant, terminalPrompt, withAccess } from '../adapters/node-network.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { args, grant } = parseGrant(process.argv.slice(2));
  withAccess({ grant, prompt: args.includes('--stdin') ? undefined : terminalPrompt() }, () => runVerifyCli(args)).then((code) => {
    process.exitCode = code;
  }).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(JSON.stringify(pendingDownload(e)?.toJSON() ?? { ok: false, error: msg }) + '\n');
    process.exitCode = 2;
  });
}
