import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { execFileSync } from 'node:child_process';

/** Inspect the actual headers, including directories. Scanning extracted file contents misses owner names and xattrs. */
/** @param {string} filename */
export async function inspectArchiveHeaders(filename) {
  const input = fs.createReadStream(filename);
  const gzip = createGunzip();
  input.on('error', cause => gzip.destroy(cause));
  let pending = Buffer.alloc(0);
  let skip = 0;
  let end = 0;
  let entries = 0;
  const invalid = () => new Error('发行归档头不合规。仅允许无本机属主、无扩展属性的普通文件与目录。');
  try {
    for await (const block of input.pipe(gzip)) {
      const data = pending.length ? Buffer.concat([pending, block]) : block;
      let i = 0;
      while (i < data.length) {
        if (skip) {
          const n = Math.min(skip, data.length - i);
          skip -= n;
          i += n;
          continue;
        }
        if (i + 512 > data.length) break;
        const header = data.subarray(i, i + 512);
        i += 512;
        if (!header.some(Boolean)) { end++; continue; }
        /**
         * @param {number} at
         * @param {number} width
         */
        const octal = (at, width) => {
          const raw = header.toString('ascii', at, at + width).split('\0')[0].trim();
          if (!/^[0-7]+$/.test(raw)) throw invalid();
          return parseInt(raw, 8);
        };
        if (end || header.subarray(265, 329).some(Boolean) || octal(108, 8) || octal(116, 8)
          || ![0, 48, 53].includes(header[156])) throw invalid();
        skip = Math.ceil(octal(124, 12) / 512) * 512;
        entries++;
      }
      pending = data.subarray(i);
    }
    if (skip || pending.length || !entries || end < 2) throw invalid();
  } finally { input.destroy(); gzip.destroy(); }
}

/**
 * @param {string} file
 * @param {string} source
 * @param {string[]} names
 */
export async function portableArchive(file, source, names) {
  const version = execFileSync('tar', ['--version'], { encoding: 'utf8' });
  const owner = /bsdtar|libarchive/i.test(version) ? ['--uid', '0', '--gid', '0'] : ['--owner=0', '--group=0'];
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, COPYFILE_DISABLE: '1' };
  delete env.TAR_OPTIONS;
  execFileSync('tar', ['--format=ustar', '--numeric-owner', ...owner, '-czf', path.basename(file),
    '-C', path.resolve(source), '--', ...names], {
    cwd: path.dirname(path.resolve(file)), env, stdio: 'pipe', timeout: 300_000,
  });
  await inspectArchiveHeaders(file);
}
