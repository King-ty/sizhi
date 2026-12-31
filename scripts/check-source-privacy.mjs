#!/usr/bin/env node
// Source & git-history privacy scanner. Avoid embedding literal secrets/personal paths in this file.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MAC_USER_SEG = '/Us' + 'ers/';
const WIN_USER_SEG = 'C:' + '\\' + 'Us' + 'ers' + '\\';
const KEY_BEGIN = '-----BEGIN ';

export const RULES = [
  { id: 'private-key', re: new RegExp(KEY_BEGIN + '(?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY' + '-----') },
  { id: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'openai-style-key', re: new RegExp('\\bsk-' + '[A-Za-z0-9_-]{24,}\\b') },
  { id: 'slack-token', re: new RegExp('\\bxox[baprs]-' + '[A-Za-z0-9-]{10,}\\b') },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'personal-mac-path', re: new RegExp(MAC_USER_SEG.replace(/\//g, '\\/') + '[A-Za-z0-9_][A-Za-z0-9_.-]*') },
  { id: 'personal-win-path', re: new RegExp(WIN_USER_SEG.replace(/\\/g, '\\\\') + '[A-Za-z0-9_.-]+') },
  { id: 'private-ip-192', re: /\b192\.168\.\d{1,3}\.\d{1,3}\b/ },
  { id: 'file-url-local', re: /file:\/\/\// },
];

const TEXT_EXT = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.yml', '.yaml',
  '.toml', '.txt', '.lean', '.c', '.h', '.cpp', '.sh', '.py', '.toml', '.gitignore', '.gitmodules', '',
]);
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * @param {string} text
 * @param {string} label
 */
export function scanText(text, label, relPath = label) {
  const findings = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      if (rule.re.test(line)) {
        // Allow documented placeholders such as <用户目录> not matching anyway; no blanket allowlist for secrets.
        findings.push({ rule: rule.id, file: label, line: i + 1, snippet: line.trim().slice(0, 120) });
      }
    }
  }
  if (path.basename(relPath) === '.env' || path.basename(relPath).startsWith('.env.')) {
    if (path.basename(relPath) !== '.env.example') {
      findings.push({ rule: 'env-file-present', file: label, line: 1, snippet: relPath });
    }
  }
  return findings;
}

/** @param {Buffer} buf */
function isProbablyText(buf) {
  if (buf.length > MAX_BYTES) return false;
  if (buf.includes(0)) return false;
  return true;
}

/**
 * @param {string} rel
 * @param {string} root
 */
function isUpstreamSubmodulePath(rel, root) {
  if (rel.startsWith('upstream/')) return true; // legacy path in pre-rename commits
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/upstream.json'), 'utf8'));
    const sub = String(cfg.submodulePath || 'third_party/lean-cn-law').replace(/\/+$/, '');
    return rel === sub || rel.startsWith(sub + '/');
  } catch {
    return rel.startsWith('third_party/lean-cn-law/');
  }
}

export function scanWorkingTree(root = REPO_ROOT) {
  const out = execFileSync(
    'git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' },
  );
  const files = out.split('\0').filter(Boolean);
  // Do not scan upstream submodule contents; upstream is a separate project with its own license and history.
  const findings = [];
  for (const rel of files) {
    if (isUpstreamSubmodulePath(rel, root)) continue;
    const full = path.join(root, rel);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (!st.isFile()) continue; // skip submodule gitlink
    if (st.size > MAX_BYTES) continue;
    const buf = fs.readFileSync(full);
    if (!isProbablyText(buf)) continue;
    const ext = path.extname(rel);
    if (!TEXT_EXT.has(ext) && !rel.endsWith('LICENSE') && !path.basename(rel).startsWith('.env')) continue;
    findings.push(...scanText(buf.toString('utf8'), rel, rel));
  }
  return findings;
}

export function scanHistory(root = REPO_ROOT) {
  let revs = '';
  try {
    revs = execFileSync('git', ['rev-list', '--all'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return [];
  }
  if (!revs) return [];
  const seenBlobs = new Map();
  const findings = [];
  const commits = revs.split('\n').filter(Boolean);
  for (const sha of commits) {
    const treeOut = execFileSync('git', ['ls-tree', '-r', '-z', sha], { cwd: root, encoding: 'utf8' });
    for (const entry of treeOut.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const meta = entry.slice(0, tab).split(' ');
      const mode = meta[0];
      const blobSha = meta[2];
      const rel = entry.slice(tab + 1);
      if (mode === '160000') continue; // submodule gitlink
      if (isUpstreamSubmodulePath(rel, root)) continue;
      if (seenBlobs.has(blobSha)) {
        for (const f of seenBlobs.get(blobSha)) {
          findings.push({ ...f, file: `${sha.slice(0, 10)}:${rel}` });
        }
        continue;
      }
      const buf = execFileSync('git', ['cat-file', 'blob', blobSha], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
      const localFindings = [];
      if (isProbablyText(buf)) {
        localFindings.push(...scanText(buf.toString('utf8'), rel, rel));
      }
      seenBlobs.set(blobSha, localFindings);
      for (const f of localFindings) {
        findings.push({ ...f, file: `${sha.slice(0, 10)}:${rel}` });
      }
    }
  }
  return findings;
}

/** @param {ReturnType<typeof scanText>} findings */
export function formatFindings(findings) {
  return findings.map((f) => `[${f.rule}] ${f.file}:${f.line} ${f.snippet}`).join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx >= 0 ? args[rootIdx + 1] : REPO_ROOT;
  const findings = scanWorkingTree(root);
  if (args.includes('--history')) {
    findings.push(...scanHistory(root));
  }
  if (findings.length) {
    console.error(`Privacy check FAILED (${findings.length} finding(s)):\n${formatFindings(findings.slice(0, 50))}`);
    process.exit(1);
  }
  console.log(`Privacy check passed${args.includes('--history') ? ' (working tree + git history)' : ' (working tree)'}.`);
}
