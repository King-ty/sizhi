import { useCallback, useLayoutEffect, useRef } from 'react';

/** A completion may commit only while it owns the newest revision of this view. */
export function useRunGuard() {
  const revision = useRef(0);
  useLayoutEffect(() => () => { revision.current += 1; }, []);
  return useCallback(() => {
    const captured = ++revision.current;
    return () => captured === revision.current;
  }, []);
}
