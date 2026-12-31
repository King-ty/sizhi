#!/usr/bin/env node
import { startStdioMcp } from './mcp-server.ts';
export * from './mcp-server.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const IS_BUNDLED = Boolean(globalThis.__SIZHI_BUNDLED__);

if (!IS_BUNDLED && process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startStdioMcp().catch((e) => {
    console.error('[sizhi-mcp] 启动失败：', e);
    process.exit(1);
  });
}
