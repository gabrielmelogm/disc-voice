import { useCallback, useRef } from "react";

/**
 * A function that keeps its identity across renders but always calls the latest `fn`,
 * so passing it down does not defeat a `memo` and never runs a stale closure.
 * Only for event handlers: do not call it while rendering.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}
