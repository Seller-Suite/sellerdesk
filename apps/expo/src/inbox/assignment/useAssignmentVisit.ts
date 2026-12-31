import { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { ASSIGNMENT_REFUSAL_STATUSES } from './constants';

/** What a visit offers its readers: whether it was refused, how to refuse it, and whether it is still current. */
export type AssignmentVisit = ReturnType<typeof useAssignmentVisit>;

// Reports whether an error is the server refusing the caller access to private data (signed out, forbidden or not found).
// NOTE: a local copy of the #82/#84 private-read helper, which is not in this branch's base; fold into one shared helper at integration.
export function isAssignmentRefusal(error: unknown): boolean {
  return error instanceof ApiError && ASSIGNMENT_REFUSAL_STATUSES.includes(error.status);
}

// Tracks one authorization visit: the first refusal latches for the life of the mount, notifies the owner once, and
// every retained callback can ask whether the visit is still live and unrefused before it acts.
// NOTE: a local copy of the #82/#84 usePrivateReadVisit; see isAssignmentRefusal.
export function useAssignmentVisit(onDenied?: () => void) {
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
