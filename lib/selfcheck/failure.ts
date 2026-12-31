import { pendingDownload } from '../resources/network.ts';
import type { SelfCheckItem } from './types.ts';

const recovery = {
  input: '请按模型说明和论据包格式更正请求后重新提交。',
  prepare: '请检查运行资源、语料登记表和版本，再由调用方重新核验。',
  spec: '请补齐同版本的模型目录与参数说明分包后重新核验。',
  model: '请检查模型执行引擎、分包和参数，再单独运行该模型复查。',
  logic: '请检查公式结构、返回类型、提取方式和 Lean 公式引擎后重试。',
  quotes: '请校验锁定语料的分包、版本与完整性，恢复后重新核验。',
  elimination: '消元未完成。请检查模型和公式执行资源后重新核验全部论据。',
} as const;

export type FailureStage = keyof typeof recovery;

/** Failures are never a SelfCheckReport. Keep private source text and file paths out of diagnostics. */
export class SelfCheckFailure extends Error {
  readonly stage: FailureStage;
  readonly resource: string;
  readonly help: string;
  readonly completedChecks: Pick<SelfCheckItem, 'code' | 'title' | 'ok'>[];

  constructor(stage: FailureStage, resource: string, checks: SelfCheckItem[], cause: unknown) {
    const detail = cause instanceof Error ? cause.message : '';
    // Expose only known resource names. An I/O exception can contain private paths or URLs.
    const file = detail.match(/(?:corpus-(?:bundle|registry)|models-index|wasm-packs|spec-pack-\d+)\.json|bridge_models(?:_p\d+)?\.(?:wasm|mjs)/)?.[0];
    const target = file || resource;
    const message = stage === 'input' && detail ? detail : recovery[stage];
    super(`核验未完成（${target}）：${message}`, { cause });
    this.name = 'SelfCheckFailure';
    this.stage = stage;
    this.resource = target;
    this.help = recovery[stage];
    this.completedChecks = checks.map(({ code, title, ok }) => ({ code, title, ok }));
  }

  toJSON() {
    const waiting = pendingDownload(this);
    if (waiting) return { ...waiting.toJSON(), stage: this.stage, completedChecks: this.completedChecks };
    return { ok: false, kind: this.stage === 'input' ? 'invalid_request' : 'execution_error',
      stage: this.stage, resource: this.resource, error: this.message,
      help: this.help, completedChecks: this.completedChecks };
  }
}

export async function checkedStep<T>(
  stage: FailureStage, resource: string, checks: SelfCheckItem[], execute: () => T | Promise<T>,
): Promise<T> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof SelfCheckFailure) throw error;
    throw new SelfCheckFailure(stage, resource, checks, error);
  }
}
