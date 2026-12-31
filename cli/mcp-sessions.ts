import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** A new HTTP request is not a new MCP client. Keep authenticated transports
 * separate so a report identifier from another client is never sufficient. */
export function mcpSessions(create: () => McpServer) {
  type Session = { server: McpServer; transport: StreamableHTTPServerTransport; idle?: NodeJS.Timeout; active: number };
  const sessions = new Map<string, Session>();
  const discard = async (id: string) => {
    const current = sessions.get(id);
    if (!current) return;
    sessions.delete(id);
    clearTimeout(current.idle);
    await current.server.close();
  };
  function error(res: ServerResponse, status: number, message: string) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, body: unknown) {
      const id = req.headers['mcp-session-id'];
      let session = typeof id === 'string' ? sessions.get(id) : undefined;
      if (id !== undefined && !session) return error(res, 404, '会话已失效，请重新连接。');
      if (!session) {
        if (req.method !== 'POST' || !isInitializeRequest(body)) return error(res, 400, '请先初始化 MCP 会话。');
        if (sessions.size >= 32) return error(res, 503, '本机会话已满，请先关闭不用的连接。');
        const current = create();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID, enableJsonResponse: true,
          onsessioninitialized(key) { sessions.set(key, entry); },
          onsessionclosed(key) { clearTimeout(entry.idle); sessions.delete(key); },
        });
        const entry: Session = { server: current, transport, active: 0 };
        session = entry;
        await current.connect(transport);
      }
      clearTimeout(session.idle);
      session.active++;
      try {
        res.setHeader('Cache-Control', 'no-store');
        await session.transport.handleRequest(req, res, body);
      } finally {
        const key = session.transport.sessionId;
        session.active--;
        if (!key) await session.server.close();
        else if (!session.active && sessions.has(key)) {
          // No execution deadline. Expire idle sessions only.
          session.idle = setTimeout(() => { void discard(key).catch(() => {}); }, 30 * 60_000).unref();
        }
      }
    },
    async close() {
      await Promise.allSettled(Array.from(sessions.keys(), discard));
    },
  };
}
