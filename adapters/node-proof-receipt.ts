import { receiptLimit } from '../lib/selfcheck/proof-progress.ts';
// The host writes only a random signing key, never a case or a proof history.
// A second CLI invocation can validate a receipt supplied by the user.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Receipt, ReceiptStore } from '../lib/selfcheck/proof-progress.ts';
import { preferenceFile } from './node-network.ts';

function key(create: boolean) {
  const dir = path.dirname(preferenceFile());
  const file = path.join(dir, 'proof-receipt.key');
  if (create && !fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw new Error('本机续跑凭据密钥不可用。');
  }
  const data = fs.readFileSync(file);
  if (data.length !== 32) throw new Error('本机续跑凭据密钥不完整。');
  return data;
}

const sign = (text: string, create: boolean) => createHmac('sha256', key(create)).update(text).digest();

export const nodeProofReceipts: ReceiptStore = {
  issue(receipt) {
    const data = 'sz1.' + Buffer.from(JSON.stringify(receipt)).toString('base64url');
    return data + '.' + sign(data, true).toString('hex');
  },
  read(token) {
    if (token.length > receiptLimit || !/^sz1\.[\w-]+\.[a-f0-9]{64}$/.test(token)) return;
    const data = token.slice(0, -65);
    if (!timingSafeEqual(sign(data, false), Buffer.from(token.slice(-64), 'hex'))) return;
    return JSON.parse(Buffer.from(data.slice(4), 'base64url').toString('utf8')) as Receipt;
  },
};
