import { ApiError } from '@repo/api-client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Tells whether a failure proves the server refused the current authentication. */
export function isAdminReadRefusal(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** Raised for a read that was aborted, retired or refused while in flight; its result is never stored or shown. */
export class StaleAdminRead extends Error {
  constructor() {
    super('The administrator read is no longer current.');
    this.name = 'StaleAdminRead';
  }
}

/** One refusal latch per mounted administrator visit: once refused or unmounted, nothing from it is current. */
export function useAdminReadVisit(onDenied?: () => void) {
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
  // Latches the refusal once for a live visit and notifies the host.
  const refuse = useCallback(() => {
    if (!active.current || latched.current) return;
    latched.current = true;
    setRefused(true);
    listener.current?.();
  }, []);
  // True only while the visit is mounted and has not been refused.
  const isCurrent = useCallback(() => active.current && !latched.current, []);
  return { refused, refuse, isCurrent };
}

export type AdminReadVisit = ReturnType<typeof useAdminReadVisit>;

/** Returns a check that is true only for the latest committed render of a live visit, so retained callbacks do nothing. */
export function useCurrentRenderCheck(visit: AdminReadVisit) {
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  return () => visit.isCurrent() && registration.current === renderToken;
}
