import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * One refusal latch per authorized visit. A refusal closes the visit for good, even one that arrives
 * late while data is on screen, and tells the app once. After the visit ends nothing it started can
 * refuse, notify or be accepted.
 */
export function useReadinessVisit(onDenied?: () => void) {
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

export type ReadinessVisit = ReturnType<typeof useReadinessVisit>;
