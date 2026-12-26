import type { JsonValue } from './types.ts';

export type LogicEvalFn = (logic: JsonValue, results: JsonValue) => Promise<JsonValue>;

export interface LogicEvalWasmModule {
  ccall: (fn: string, returnType: string, argTypes: string[], args: (string | number)[]) => number | string | null;
  UTF8ToString: (ptr: number) => string;
  _bridge_free_c: (ptr: number) => void;
}

export function makeWasmLogicEvalFn(mod: LogicEvalWasmModule): LogicEvalFn {
  return async (logic, results) => {
    const ptr = Number(mod.ccall(
      'logic_eval_c',
      'number',
      ['string', 'string'],
      [JSON.stringify(logic), JSON.stringify(results)],
    ));
    if (!ptr) throw new Error('WASM logic_eval_c 返回空指针');
    try {
      const parsed = JSON.parse(mod.UTF8ToString(ptr)) as { ok?: boolean; result?: JsonValue; error?: string };
      if (!parsed.ok) throw new Error(parsed.error || 'Lean 公式求值返回错误');
      return parsed.result ?? null;
    } finally {
      mod._bridge_free_c(ptr);
    }
  };
}
