import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);

// Keep hashes defined over the original resource bytes. Only transport is compressed.
/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {Uint8Array} bytes
 */
export async function sendCatalog(req, res, bytes) {
  const accepted = String(req.headers['accept-encoding'] ?? '').split(',');
  const enabled = accepted.some(value => {
    const [encoding, ...fields] = value.trim().toLowerCase().split(/\s*;\s*/);
    return encoding === 'gzip' && fields.every(f => /^q=(?:1(?:\.0{0,3})?|0\.\d{1,3})$/.test(f) && Number(f.slice(2)) > 0);
  });
  const output = enabled ? await compress(bytes, { level: 4 }) : bytes;
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Content-Length': output.length,
    Vary: 'Accept-Encoding',
    ...(enabled ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(output);
}
