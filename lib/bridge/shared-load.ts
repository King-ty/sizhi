/** Concurrent requests share one load. Only a new explicit call may retry a failure. */
export function sharedLoad<T>(load: () => T | Promise<T>): () => Promise<T> {
  let current: Promise<T> | undefined;
  return () => {
    if (current) return current;
    const pending = Promise.resolve().then(load);
    current = pending;
    pending.catch(() => { if (current === pending) current = undefined; });
    return pending;
  };
}
