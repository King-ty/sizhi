import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const SKILL_DIR_NAME = 'legal-verifier';
export const EXAMPLE_NAMES = [
  'selfcheck.example.json',
  'selfcheck.reject.example.json',
  'selfcheck.elimination.example.json',
];

export interface Receipt {
  tool?: string;
  configPath?: string;
  installedAt?: string;
  version: 1;
  configKey: string;
  createdConfigFile: boolean;
  skillFiles: Record<string, string>;
  skillDir?: string | null;
  serverEntry: unknown;
  serverEntrySha256: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validReceipt(value: unknown): value is Receipt {
  return isPlainObject(value) && value.version === 1 && typeof value.configKey === 'string' &&
    typeof value.createdConfigFile === 'boolean' && typeof value.serverEntrySha256 === 'string' &&
    (value.skillDir == null || typeof value.skillDir === 'string') &&
    isPlainObject(value.skillFiles) && Object.entries(value.skillFiles).every(([name, hash]) =>
      (name === 'SKILL.md' || EXAMPLE_NAMES.some(file => 'examples/' + file === name))
      && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash));
}

export function writeFileAtomic(filePath: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${randomUUID()}`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function receiptPathFor(configPath: string) {
  return `${configPath}.sizhi-install.json`;
}

export function readReceipt(configPath: string): { receipt: Receipt | null; warning: string | null } {
  const p = receiptPathFor(configPath);
  if (!fs.existsSync(p)) return { receipt: null, warning: null };
  try {
    const j: unknown = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!validReceipt(j) || (j.tool !== undefined && j.tool !== 'sizhi')
      || (j.configPath !== undefined && j.configPath !== configPath)) {
      return { receipt: null, warning: `安装记录文件版本或格式无法识别，已按无安装记录处理：${p}` };
    }
    return { receipt: j, warning: null };
  } catch {
    return { receipt: null, warning: `安装记录文件不是合法 JSON，已按无安装记录处理：${p}` };
  }
}

export interface SharedSkill { skillOnly: boolean; legacyConfigs: string[] }
type Source = { configPath: string; skillBase: string; shared?: SharedSkill };

// The shared receipt sits beside the Skill folder. It has no MCP entry.
// A v1 client receipt may still contain both components. Read those in place
// for preview, then split them only on a confirmed install or uninstall.
export function loadRecords(target: Source, explicitSkillDir?: string) {
  const { configPath, shared } = target;
  const clientPath = receiptPathFor(configPath);
  const local = shared?.skillOnly ? { receipt: null, warning: null } : readReceipt(configPath);
  const skillDir = !explicitSkillDir && local.receipt?.skillDir
    ? path.resolve(local.receipt.skillDir) : path.join(target.skillBase, SKILL_DIR_NAME);
  const legacy: { source: string; receipt: Receipt }[] = [];
  if (!shared) return { ...local, clientPath, configPath, skillDir, skillPath: undefined, legacy };

  const owner = readReceipt(skillDir);
  const skillPath = receiptPathFor(skillDir);
  for (const source of shared.legacyConfigs) {
    const { receipt } = source === configPath ? local : readReceipt(source);
    if (receipt?.skillDir && path.resolve(receipt.skillDir) === skillDir) legacy.push({ source, receipt });
  }
  const skill = owner.receipt ?? legacy[0]?.receipt;
  const client = local.receipt;
  const receipt: Receipt | null = !client && !skill ? null : {
    version: 1, configKey: client?.configKey ?? 'mcpServers',
    createdConfigFile: client?.createdConfigFile ?? false,
    serverEntry: client?.serverEntry ?? null, serverEntrySha256: client?.serverEntrySha256 ?? '',
    skillDir: skill ? skillDir : null, skillFiles: skill?.skillFiles ?? {},
  };
  return { clientPath, configPath, legacy, skillDir, skillPath, receipt, warning: local.warning ?? owner.warning,
    hadClient: !!client, hadSkill: !!owner.receipt, skillOnly: shared.skillOnly };
}

function writeRecord(source: string, next: Receipt, existed: boolean) {
  const file = receiptPathFor(source);
  if (next.serverEntrySha256 || Object.keys(next.skillFiles).length) {
    const record = { ...next, tool: 'sizhi', configPath: source, installedAt: new Date().toISOString() };
    writeFileAtomic(file, JSON.stringify(record, null, 2) + '\n');
  } else if (existed) {
    fs.rmSync(file, { force: true });
  }
}

export function saveRecords(state: ReturnType<typeof loadRecords>, next: Receipt, touchSkill: boolean) {
  if (!state.skillPath) {
    writeRecord(state.configPath, next, !!state.receipt);
    return;
  }
  if (touchSkill || state.legacy.length) writeRecord(state.skillDir, {
    version: 1, configKey: 'mcpServers', createdConfigFile: false,
    serverEntry: null, serverEntrySha256: '', skillDir: state.skillDir, skillFiles: next.skillFiles,
  }, state.hadSkill);
  if (!state.skillOnly) {
    writeRecord(state.configPath, { ...next, skillDir: null, skillFiles: {} }, state.hadClient);
  }
  for (const { source, receipt } of state.legacy) {
    if (source !== state.configPath) writeRecord(source, { ...receipt, skillDir: null, skillFiles: {} }, true);
  }
}
