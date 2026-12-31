import { type Component, componentOf, inventoryPath, extensions, type Extension } from './manifest.ts';
import { sha256Hex } from '../selfcheck/sha256.ts';

export type NetworkMode = 'online' | 'offline';
export type DownloadPrompt = (request: DownloadRequest) => Promise<boolean | 'task'>;
export interface DownloadRequest {
  source: string;
  component: Component | 'inventory';
  purpose: string;
  file: string;
  bytes: number | null;
  sha256?: string;
  grant: string;
  taskGrant?: string;
}

const purpose: Record<DownloadRequest['component'], string> = {
  inventory: '校验资源版本、文件大小和摘要', models: '查找模型与原始参数', corpus: '核对锁定原文',
  wasm: '执行 Lean 模型或公式', graph: '检查关联缺漏', basis: '核对上位法依据', scan: '检索原文与模型',
  sqlite: '准备已明确选择的 SQLite 检索资源', z3: '准备已明确选择的 Z3 求解器', proof: '准备已明确选择的 Lean 证明组件',
};

export function downloadRequest(source: string, file: string, bytes?: number, digest?: string): DownloadRequest {
  const component = file === inventoryPath ? 'inventory' : componentOf(file);
  const grant = sha256Hex(JSON.stringify([source, file, bytes ?? null, digest ?? null]));
  const taskGrant = extensions.includes(component as Extension) ? undefined : sha256Hex(JSON.stringify(['required-base', source]));
  return { file, component, source, taskGrant, purpose: purpose[component], bytes: bytes ?? null, sha256: digest, grant };
}

export function describeDownload(r: DownloadRequest): string {
  return `本地缺少 ${r.component} 资源 ${r.file}，用于${r.purpose}。来源 ${r.source}，${r.bytes == null ? '体积暂未知' : r.bytes + ' 字节'}。不会上传输入内容。`;
}

export class DownloadPending extends Error {
  readonly request: DownloadRequest;
  readonly denied: boolean;
  constructor(req: DownloadRequest, denied = false) {
    super(`离线模式（--offline）下本地缓存未命中。${describeDownload(req)}${denied ? '本次已拒绝。' : '需要用户授权。'}`);
    this.name = 'DownloadPending';
    this.request = req;
    this.denied = denied;
  }
  toJSON() {
    return { ok: false, kind: this.denied ? 'download_declined' : 'authorization_required', error: this.message,
      resource: this.request.file, request: this.request,
      help: this.denied ? '本次操作已停止。可导入同版本资源后重试。' : '请先询问用户。同意后只对原请求授予该文件一次下载权限。',
      taskScope: this.denied || !this.request.taskGrant ? undefined : {
        description: '仅限本次任务从同一来源补齐所需基础文件，大小随使用范围确定，不含任何扩展。',
        cli: ['--allow-resource', this.request.taskGrant], downloadGrant: this.request.taskGrant,
      },
      resume: this.denied ? null : { repeatOriginalRequest: true, cli: ['--allow-resource', this.request.grant], downloadGrant: this.request.grant } };
  }
}

export function pendingDownload(cause: unknown): DownloadPending | undefined {
  const visited = new Set<unknown>();
  while (cause instanceof Error && !visited.has(cause)) {
    if (cause instanceof DownloadPending) return cause;
    visited.add(cause);
    cause = cause.cause;
  }
  return undefined;
}
