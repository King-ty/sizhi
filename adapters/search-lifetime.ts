export const DEFAULT_SEARCH_IDLE_MS = 15 * 60 * 1000;
export type Schedule = (delay: number, expire: () => void) => () => void;

export function searchIdleMs(value?: string | number | null): number {
  if (value === undefined || value === null || value === '') return DEFAULT_SEARCH_IDLE_MS;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > 2_147_483_647) throw new Error('检索空闲时间须为 0 到 2147483647 的整数毫秒，0 关闭自动释放。');
  return n;
}

const schedule: Schedule = (delay, expire) => {
  const timer = setTimeout(expire, delay);
  if (typeof timer === 'object') timer.unref?.();
  return () => clearTimeout(timer);
};

/** An idle timer belongs to the last completed use. In-flight requests, including
 * those still opening their first database, keep that generation alive. */
export function idleResource<T extends object>(
  create: () => T, dispose: (value: T) => void | Promise<void>, idleMs = DEFAULT_SEARCH_IDLE_MS, after = schedule,
) {
  let value: T | undefined;
  let users = 0;
  let revision = 0;
  let cancel: (() => void) | undefined;
  let releaseRequested = false;
  let delay = searchIdleMs(idleMs);
  const stop = () => { revision++; cancel?.(); cancel = undefined; };
  const release = async () => {
    stop();
    if (users) { releaseRequested = true; return; }
    releaseRequested = false;
    const previous = value;
    value = undefined;
    if (previous) await dispose(previous);
  };
  const arm = () => {
    stop();
    if (users || !value || !delay) return;
    const token = revision;
    cancel = after(delay, () => { if (token === revision) void release(); });
  };
  return {
    async use<R>(operation: (item: T) => Promise<R>): Promise<R> {
      stop();
      users++;
      try { return await operation(value ??= create()); }
      finally {
        users--;
        if (!users && releaseRequested) await release();
        else if (!users) arm();
      }
    },
    setIdleMs(ms: number) { delay = searchIdleMs(ms); arm(); },
    isLoaded() { return !!value; },
    release,
  };
}
