import { Transform } from 'node:stream';
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/sdk/shared/stdio.js';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { ModelInputError } from '../lib/bridge/schema-validate.ts';

/** The SDK parses JSON before the tool handler runs. Validate each raw line before that boundary. */
export function strictStdioInput(reject: (message: string) => void) {
  const parts: Buffer[] = [];
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        const part = chunk.subarray(start, end < 0 ? chunk.length : end + 1);
        bytes += part.length;
        if (bytes > STDIO_DEFAULT_MAX_BUFFER_SIZE) return done(new Error('MCP 输入超过消息大小上限。'));
        parts.push(part);
        if (end < 0) break;
        const line = Buffer.concat(parts, bytes);
        parts.length = 0;
        bytes = 0;
        start = end + 1;
        try { parseExactJson(line.toString('utf8')); }
        catch (err) {
          reject(err instanceof ModelInputError ? err.message : 'JSON 解析失败');
          continue;
        }
        this.push(line);
      }
      done();
    },
  });
}
