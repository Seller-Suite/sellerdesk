import { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Whether a failed read is the server saying this session may no longer see the data (401, 403 or 404). */
export function isPrivateReadRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/**
 * One refusal latch per mounted authenticated visit, the same contract as the app's private read visit
 * (apps/expo providers/usePrivateReadVisit, which a package cannot import). A refusal latches until the
 * visit is replaced by a fresh scope, and a retired visit can neither refuse nor call back.
 */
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
  /** Latches the denial once, and only while this visit is still mounted. */
  const refuse = useCallback(() => {
    if (!active.current || latched.current) return;
    latched.current = true;
    setRefused(true);
    listener.current?.();
  }, []);
  /** Whether this visit is still mounted and has not been refused. */
  const isCurrent = useCallback(() => active.current && !latched.current, []);
  return { refused, refuse, isCurrent };
}

/** The shape of a private read visit; a host's own visit satisfies it, so one latch can serve all its reads. */
export type PrivateReadVisit = {
  refused: boolean;
  refuse: () => void;
  isCurrent: () => boolean;
};
