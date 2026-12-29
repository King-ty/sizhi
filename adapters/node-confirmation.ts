import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { digest } from '../lib/snapshot/format.ts';

declare global {
  var __SIZHI_CONFIRMATION__: string | undefined;
}

export type ExportOutcome = 'download_requested' | 'cancelled' | 'timeout' | 'unavailable' | 'failed';
interface Confirmation {
  input: unknown;
  reportHash?: string;
  prepare(full: boolean, signal: AbortSignal): Promise<Uint8Array>;
  signal?: AbortSignal;
  timeoutMs?: number;
  launch?: (url: string) => Promise<boolean>;
}

function launch(url: string) {
  const os = process.platform;
  if (process.env.SSH_CONNECTION || (os === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)) return Promise.resolve(false);
  const [file, ...args] = os === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : os === 'darwin' ? ['/usr/bin/open', url] : ['xdg-open', url];
  return new Promise<boolean>(resolve => {
    const opener = spawn(file, args, { stdio: 'ignore', windowsHide: true, shell: false });
    opener.once('error', () => resolve(false));
    opener.once('exit', code => resolve(code === 0));
  });
}

async function script(): Promise<string> {
  if (globalThis.__SIZHI_CONFIRMATION__) return globalThis.__SIZHI_CONFIRMATION__;
  const { confirmationScript } = await import(new URL('../scripts/portable-build.mjs', import.meta.url).href);
  return confirmationScript();
}

let active = false;
/** A one-use, loopback-only page. No local path, password or browser capability ever passes through the agent. */
export async function requestConfirmation(opts: Confirmation): Promise<ExportOutcome> {
  if (active) return 'unavailable';
  if (opts.signal?.aborted) return 'cancelled';
  active = true;
  const server = http.createServer();
  const controller = new AbortController();
  const key = randomBytes(32).toString('hex');
  const nonce = randomBytes(18).toString('base64');
  let close!: (outcome: ExportOutcome) => void;
  const result = new Promise<ExportOutcome>(resolve => { close = resolve; });
  const abort = () => close('cancelled');
  opts.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => close('timeout'), opts.timeoutMs ?? 5 * 60_000);
  try {
    const code = await script();
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>在本机保存核验快照 · 司直</title>
      <style nonce="${nonce}">:root{color-scheme:light dark}body{font:16px/1.65 system-ui,sans-serif;max-width:36rem;margin:6vh auto;padding:0 1.2rem;overflow-wrap:anywhere}
      h1{font-size:1.55rem}section{padding:.8rem 0;border-top:1px solid #8793a980}label{display:block;margin:.6rem 0}
      button,input{font:inherit;max-width:100%;box-sizing:border-box}button{padding:.38rem .8rem;border:1px solid #95a4ba;border-radius:.4rem;cursor:pointer;margin:.35rem .4rem 0 0}
      button.primary{background:#205bd7;color:white;border-color:transparent}button:disabled{opacity:.55;cursor:default}
      input[type=password],input[type=text]{display:block;width:100%;padding:.35rem}
      small{display:block;opacity:.86}code{font-size:.85rem}</style></head><body><main></main>
      <script nonce="${nonce}">${code.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
    server.on('error', () => close('unavailable'));
    const ready = await Promise.race([
      new Promise<boolean>(resolve => server.listen(0, '127.0.0.1', () => resolve(true))),
      result.then(() => false),
    ]);
    if (!ready) return await result;
    const addr = server.address();
    if (!addr || typeof addr === 'string') return 'unavailable';
    const host = `127.0.0.1:${addr.port}`;
    const origin = `http://${host}`;
    let prepared = false;
    let preparing = false;
    server.on('request', async (req, res) => {
      const reply = (status: number, value: string | Uint8Array, type = 'text/plain; charset=utf-8') => {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
          'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` });
        res.end(value);
      };
      if (req.headers.host !== host) return reply(403, '');
      if (req.method === 'GET' && req.url === '/') return reply(200, html, 'text/html; charset=utf-8');
      if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + key || req.headers.origin !== origin ||
        req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)) return reply(403, '');
      if (req.url === '/preview') return reply(200, JSON.stringify({
        inputDigest: digest(opts.input), reportHash: opts.reportHash,
      }), 'application/json');
      if (req.url === '/cancel' || (req.url === '/done' && prepared)) {
        res.once('finish', () => close(req.url === '/cancel' ? 'cancelled' : 'download_requested'));
        return reply(200, '');
      }
      if (preparing || prepared || !['/environment', '/full'].includes(req.url ?? '')) return reply(409, '');
      preparing = true;
      try {
        const zip = await opts.prepare(req.url === '/full', controller.signal);
        if (controller.signal.aborted || res.destroyed) return;
        prepared = true;
        reply(200, zip, 'application/zip');
      } catch {
        if (!res.destroyed) {
          res.once('finish', () => close('failed'));
          reply(400, '未完成核验或资源不可用。请在本机核对报告及资源后重试。');
        }
      } finally { preparing = false; }
    });
    void (opts.launch ?? launch)(origin + '/#' + key).then(ok => { if (!ok) close('unavailable'); }, () => close('unavailable'));
    return await result;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', abort);
    controller.abort();
    server.close();
    server.closeAllConnections();
    active = false;
  }
}
