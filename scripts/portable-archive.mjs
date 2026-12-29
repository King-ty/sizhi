import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { execFileSync } from 'node:child_process';

/**
 * Inspect real ustar headers before extraction, including directories and ownership.
 * @param {string} filename
 * @param {number} [maximumBytes]
 */
export async function inspectArchiveHeaders(filename, maximumBytes = Number.MAX_SAFE_INTEGER) {
  const input = fs.createReadStream(filename);
  const gzip = createGunzip();
  input.on('error', cause => gzip.destroy(cause));
  let pending = Buffer.alloc(0);
  let skip = 0;
  let end = 0;
  /** @type {Map<string, number>} */
  const files = new Map();
  /** @type {Set<string>} */
  const entries = new Set();
  let bytes = 0;
  let streamBytes = 0;
  const invalid = () => new Error('发行归档头不合规。仅允许无本机属主、无扩展属性的普通文件与目录。');
  try {
    for await (const block of input.pipe(gzip)) {
      streamBytes += block.length;
      if (streamBytes > maximumBytes + 16 * 1024 * 1024) throw invalid();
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
        const checksum = octal(148, 8);
        let sum = 0;
        for (let j = 0; j < 512; j++) sum += j >= 148 && j < 156 ? 32 : header[j];
        if (end || checksum !== sum || header.toString('latin1', 257, 265) !== 'ustar\0' + '00'
          || header.subarray(265, 329).some(Boolean) || octal(108, 8) || octal(116, 8)
          || ![0, 48, 53].includes(header[156]) || header.subarray(157, 257).some(Boolean)) throw invalid();
        /**
         * @param {number} start
         * @param {number} length
         */
        const field = (start, length) => header.toString('latin1', start, start + length).replace(/\0+$/, '');
        const directory = header[156] === 53;
        const prefix = field(345, 155);
        const member = (prefix ? prefix + '/' : '') + field(0, 100);
        const name = directory ? member.replace(/\/$/, '') : member;
        const size = octal(124, 12);
        if (name.split('/').some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)
            || part.endsWith('.') || /^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part))
          || entries.has(name.toLowerCase()) || entries.size >= 16000 || (directory && size !== 0)) throw invalid();
        entries.add(name.toLowerCase());
        bytes += size;
        if (bytes > maximumBytes) throw new Error('归档解压体积超过预算。');
        if (!directory) files.set(name, size);
        skip = Math.ceil(size / 512) * 512;
      }
      pending = data.subarray(i);
    }
    if (skip || pending.length || !files.size || end < 2) throw invalid();
    return { files, bytes };
  } finally { input.destroy(); gzip.destroy(); }
}

function archiveEnv() {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, COPYFILE_DISABLE: '1' };
  delete env.TAR_OPTIONS;
  return env;
}

// GNU tar can interpret a Windows drive letter as a remote host. Open the
// input file in Node and let tar read stdin in its own working directory.
/**
 * @param {string} file
 * @param {string[]} args
 * @param {{cwd?: string, maxBuffer?: number}} [options]
 */
function readLocalTar(file, args, { cwd, maxBuffer = 16 * 1024 * 1024 } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    return execFileSync('tar', args, {
      cwd, env: archiveEnv(), timeout: 300_000, maxBuffer, encoding: 'utf8',
      stdio: [fd, 'pipe', 'pipe'],
    });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    throw Object.assign(new Error('无法处理本地归档，请检查 tar、gzip 和归档内容。'), { code });
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * @param {string} file
 * @param {{verbose?: boolean, maxBuffer?: number}} [options]
 */
export function listLocalArchive(file, { verbose, maxBuffer } = {}) {
  return readLocalTar(file, [verbose ? '-tvzf' : '-tzf', '-'], { maxBuffer });
}

/**
 * @param {string} file
 * @param {string} target
 * @param {string[]} [members]
 */
export function extractLocalArchive(file, target, members = []) {
  readLocalTar(file, ['-xzf', '-', '--', ...members], { cwd: target });
}

/**
 * @param {string} file
 * @param {string} source
 * @param {string[]} names
 */
export function writeLocalArchive(file, source, names) {
  const version = execFileSync('tar', ['--version'], { env: archiveEnv(), encoding: 'utf8' });
  const owner = /bsdtar|libarchive/i.test(version) ? ['--uid', '0', '--gid', '0'] : ['--owner=0', '--group=0'];
  // bsdtar pads stdout to a tape block, which Web DecompressionStream rejects.
  // Use a local name in the output directory, even for paths on another drive.
  execFileSync('tar', ['--format=ustar', '--numeric-owner', ...owner, '-czf', './' + path.basename(file),
    '-C', path.resolve(source).split(path.sep).join('/'), '--', ...names], {
    cwd: path.dirname(path.resolve(file)), env: archiveEnv(), stdio: 'pipe', timeout: 300_000,
  });
}

/**
 * @param {string} file
 * @param {string} source
 * @param {string[]} names
 */
export async function portableArchive(file, source, names) {
  writeLocalArchive(file, source, names);
  await inspectArchiveHeaders(file);
}
