#!/usr/bin/env node
// Unified `sizhi` entry: --version | mcp | install | uninstall | search | gaps | search-engine | serve | selfcheck(list/spec/run...).

import { accessFailure, parseGrant, readPreferences, setNetworkMode, setSearchEngine, terminalPrompt, withAccess } from '../adapters/node-network.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { buildInfo, currentRelease } from './build-info.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startStdioMcp } from './mcp-server.mjs';
import { resolveNodeResourceSource } from './node-runtime.mjs';
import { runSnapshotCli } from './snapshot.ts';
import { runProofCli } from './prove.mjs';
import { runCollideCli } from './collide.mjs';
import { runVerifyCli } from './verify.mjs';
import { runInstallCli } from './install.mjs';
import { runServeCli } from './serve.mjs';
import { bindInstalledRuntime } from './runtime-binding.mjs';
import { runRuntimeCli } from './runtime-install.mjs';
import { runResourcesCli } from './resources.mjs';
import { runRemoteCli } from '../client/index.mjs';
import { runComponentCli } from './components.mjs';
import { runGapsCli, runSearchCli } from './search-cli.mjs';

const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

function versionText() {
  return globalThis.__SIZHI_VERSION__ || currentRelease.applicationVersion;
}

function extractBridgeOpts(argv) {
  const bridgeOpts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--offline') bridgeOpts.offline = true;
    else if (a === '--base-url') bridgeOpts.baseUrl = argv[++i];
    else if (a === '--cache-dir') bridgeOpts.cacheDir = argv[++i];
    else rest.push(a);
  }
  return { bridgeOpts, rest };
}

export async function runSizhiMain(argv = process.argv.slice(2)) {
  if (IS_BUNDLED) bindInstalledRuntime(buildInfo());
  if (argv.includes('--version') || argv.includes('-v') || argv[0] === 'version') {
    process.stdout.write(`${argv.includes('--json') ? JSON.stringify(buildInfo()) : versionText()}\n`);
    return 0;
  }

  const { args, grant } = parseGrant(argv);
  if (args[0] === '--offline' && args.length > 1) args.push(args.shift());
  if (args[0] === 'config') {
    if (args.at(-1) === '--json') args.pop();
    if (args.length === 1 || (args.length === 2 && args[1] === 'get')) {
      process.stdout.write(JSON.stringify(readPreferences()) + '\n');
    } else if (args.length === 4 && args[1] === 'set' && args[2] === 'network') {
      process.stdout.write(JSON.stringify(setNetworkMode(args[3])) + '\n');
    } else if (args.length === 4 && args[1] === 'set' && args[2] === 'search-engine') {
      process.stdout.write(JSON.stringify(setSearchEngine(args[3])) + '\n');
    } else throw new Error('请使用 sizhi config get、sizhi config set network online|offline 或 sizhi config set search-engine scan|sqlite-fts5。');
    return 0;
  }
  if (args[0] === 'mcp' || args[0] === 'serve') {
    if (grant) throw new Error('长驻服务只接受单次工具调用或单个 HTTP 请求的授权。');
    return dispatch(args);
  }
  const extensions = args[0] === 'prove' ? (args.includes('--z3') ? ['proof', 'z3'] : ['proof'])
    : ['component', 'search-engine'].includes(args[0]) && ['install', 'update'].includes(args[1])
      ? [args[0] === 'search-engine' ? 'sqlite' : args[2]] : [];
  return withAccess({ grant, extensions, prompt: args.includes('--stdin') ? undefined : terminalPrompt() }, async () => {
    try { return await dispatch(args); }
    catch (e) {
      const pending = pendingDownload(e) ?? accessFailure();
      if (!pending) throw e;
      process.stderr.write(JSON.stringify(pending.toJSON()) + '\n');
      return 2;
    }
  });
}

async function dispatch(argv) {
  const cmd = argv[0];
  const sub = argv.slice(1);
  if (cmd === 'mcp') {
    const { bridgeOpts } = extractBridgeOpts(sub);
    const engineArgIdx = sub.indexOf('--engine');
    const engine = engineArgIdx >= 0 ? (sub[engineArgIdx + 1] || 'wasm') : (process.env.SIZHI_MODEL_ENGINE || 'wasm');
    await startStdioMcp({ engine, bridgeOpts });
    return undefined; // keep process alive on stdio
  }
  if (cmd === 'snapshot') {
    const { bridgeOpts, rest } = extractBridgeOpts(sub);
    return runSnapshotCli(rest, () => resolveNodeResourceSource(undefined, bridgeOpts));
  }
  if (cmd === 'prove') {
    const { bridgeOpts, rest } = extractBridgeOpts(sub);
    return runProofCli(rest, bridgeOpts);
  }
  if (cmd === 'collide') {
    const { bridgeOpts, rest } = extractBridgeOpts(sub);
    return runCollideCli(rest, bridgeOpts);
  }
  if (cmd === 'runtime') return runRuntimeCli(sub);
  if (cmd === 'resources') return runResourcesCli(sub);
  if (cmd === 'install') {
    return runInstallCli(sub, 'install');
  }
  if (cmd === 'uninstall') {
    return runInstallCli(sub, 'uninstall');
  }
  if (cmd === 'remote') {
    return runRemoteCli(sub);
  }
  if (cmd === 'serve') {
    await runServeCli(sub);
    return undefined; // keep process alive on HTTP listen
  }
  if (cmd === 'search') {
    return runSearchCli(sub);
  }
  if (cmd === 'gaps') {
    return runGapsCli(sub);
  }
  if (cmd === 'component' || cmd === 'search-engine') {
    return runComponentCli(sub, {}, cmd === 'search-engine');
  }

  return runVerifyCli(argv);
}

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runSizhiMain().then((code) => {
    if (typeof code === 'number') process.exitCode = code;
  }).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(JSON.stringify({ ok: false, error: msg }) + '\n');
    process.exitCode = 2;
  });
}
