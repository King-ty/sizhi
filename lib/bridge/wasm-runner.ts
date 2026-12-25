import type { JsonValue, ModelBridge, ModelSpec, ModelSummary, RunResult } from './types.ts';

export type WasmCallFn = (modelId: string, argsJson: string) => Promise<string>;

export class WasmRunner implements ModelBridge {
  private meta: ModelBridge;
  private callWasm: WasmCallFn;

  constructor(metaBridge: ModelBridge, callWasm: WasmCallFn) {
    this.meta = metaBridge;
    this.callWasm = callWasm;
  }

  listModels(filter?: { lawId?: string; text?: string }): Promise<ModelSummary[]> {
    return this.meta.listModels(filter);
  }

  getModelSpec(modelId: string): Promise<ModelSpec> {
    return this.meta.getModelSpec(modelId);
  }

  async run(modelId: string, args: JsonValue[]): Promise<RunResult> {
    const rawStr = await this.callWasm(modelId, JSON.stringify(args));
    let parsed: { ok?: boolean; result?: JsonValue; error?: string };
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      return { status: 'error', message: `WASM 返回非 JSON：${rawStr.slice(0, 120)}`, engine: 'wasm', exhaustive: false };
    }
    if (!parsed.ok) {
      return { status: 'error', message: parsed.error || 'WASM 模型执行返回错误', engine: 'wasm', exhaustive: false };
    }
    return { status: 'ok', result: parsed.result, engine: 'wasm', exhaustive: false };
  }
}
