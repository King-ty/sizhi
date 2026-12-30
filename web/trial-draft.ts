import { filingClockValue } from '../lib/bridge/filing-clock.ts';
import type { JsonValue, ParamFieldSpec } from '../lib/bridge/types.ts';
import { validateValueAgainstParam } from '../lib/bridge/schema-validate.ts';

// Only an editing draft may contain undefined. In particular, JSON.stringify
// would silently replace a missing tuple/list item with an explicit null.
export type DraftValue = undefined | null | boolean | number | string | DraftValue[] | { [key: string]: DraftValue };

export function missingPath(draft: DraftValue, path: string): string | null {
  if (draft === undefined) return path;
  if (Array.isArray(draft)) {
    for (let i = 0; i < draft.length; i++) {
      const missing = missingPath(draft[i], path + '[' + i + ']');
      if (missing) return missing;
    }
  } else if (draft && typeof draft === 'object') {
    for (const [key, child] of Object.entries(draft)) {
      const missing = missingPath(child, path + '.' + key);
      if (missing) return missing;
    }
  }
  return null;
}

export function isFilled(value: DraftValue): value is JsonValue {
  return missingPath(value, '$') === null;
}

export function draftJson(value: DraftValue, space?: number): string {
  return isFilled(value) ? JSON.stringify(value, null, space) : '';
}

export function trialErrors(params: ParamFieldSpec[], draft: DraftValue[]): (string | null)[] {
  return params.map((param, i) => {
    const label = '参数 ' + (i + 1) + '（' + param.name + '）';
    const missing = missingPath(draft[i], label);
    if (missing) return missing + ' 尚未填写';
    try {
      const actual = filingClockValue(param, draft[i] as JsonValue, i, []);
      return validateValueAgainstParam(param, actual, label);
    } catch (err) { return err instanceof Error ? err.message : String(err); }
  });
}
