#!/usr/bin/env node
import { runSizhiMain } from './sizhi.ts';
export * from './sizhi.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runSizhiMain().then((code) => {
    if (typeof code === 'number') process.exitCode = code;
  }).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(JSON.stringify({ ok: false, error: msg }) + '\n');
    process.exitCode = 2;
  });
}
