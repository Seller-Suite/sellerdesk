import { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export function isPrivateReadRefusal(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** One refusal latch per authenticated visit, independent of its retired filters and views. */
export function usePrivateReadVisit(onDenied?: () => void) {
  const [refused, setRefused] = useState(false);
  const active = useRef(false);
  const latched = useRef(false);
  const listener = useRef(onDenied);
  useLayoutEffect(() => {
    listener.current = onDenied;
  }, [onDenied]);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const refuse = useCallback(() => {
    if (!active.current || latched.current) return;
    latched.current = true;
    setRefused(true);
    listener.current?.();
  }, []);
  const isCurrent = useCallback(() => active.current && !latched.current, []);
  return { refused, refuse, isCurrent };
}

export type PrivateReadVisit = ReturnType<typeof usePrivateReadVisit>;
