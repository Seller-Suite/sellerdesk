import type { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** What a mounted read keeps for one access visit: the refusal it latched, if any, and the checks around it. */
export type AccessVisit = {
  /** The first refusal (401, 403 or 404) this visit saw; it is never replaced or cleared. */
  refusal: ApiError | null;
  /** Latches a refusal for the scope the read was sent under; ignored once the visit retired, already latched, or the scope is not the visit's. */
  refuse: (error: ApiError, scopeKey: string) => void;
  /** True while the visit is mounted, no refusal has been latched and, when a scope is given, it is still the visit's scope. */
  isCurrent: (forScope?: string) => boolean;
};

/**
 * One refusal latch per mounted visit (the same shape as the order list's visit): it becomes active when the
 * component mounts and retires when it unmounts, so an answer that arrives after the user, workspace, role or
 * order changed, or after the screen was left, latches nothing and calls nothing. A later success or error
 * never clears a latched refusal.
 */
export function useAccessVisit(
  scopeKey: string,
  onDenied?: (error: ApiError) => void
): AccessVisit {
  const [refusal, setRefusal] = useState<ApiError | null>(null);
  const active = useRef(false);
  const latched = useRef(false);
  const scope = useRef(scopeKey);
  const listener = useRef(onDenied);
  useLayoutEffect(() => {
    scope.current = scopeKey;
    listener.current = onDenied;
  }, [scopeKey, onDenied]);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const refuse = useCallback((error: ApiError, forScope: string) => {
    if (!active.current || latched.current || forScope !== scope.current) return;
    latched.current = true;
    setRefusal(error);
    listener.current?.(error);
  }, []);
  const isCurrent = useCallback(
    (forScope?: string) =>
      active.current && !latched.current && (forScope === undefined || forScope === scope.current),
    []
  );

  return { refusal, refuse, isCurrent };
}
