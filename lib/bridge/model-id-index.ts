import type { ModelBridge } from './types.ts';

/** A bridge belongs to one version. Never infer catalogue membership from graph edges. */
const indexes = new WeakMap<ModelBridge, Promise<ReadonlySet<string>>>();

export function modelIdIndex(bridge: ModelBridge): Promise<ReadonlySet<string>> {
  const cached = indexes.get(bridge);
  if (cached) return cached;
  const ids = bridge.listModels({ includeUnsupported: true }).then((rows) => new Set(rows.map((row) => row.id)));
  indexes.set(bridge, ids);
  ids.catch(() => { if (indexes.get(bridge) === ids) indexes.delete(bridge); });
  return ids;
}
