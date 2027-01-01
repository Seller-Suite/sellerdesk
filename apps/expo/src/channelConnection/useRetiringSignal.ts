import { useLayoutEffect, useState } from 'react';

// An abort signal bound to one scope key. It is created when the key first renders and aborted when the key changes or the
// host unmounts, and it is never returned once aborted, so a retired scope fails closed instead of acting.
export function useRetiringSignal(key: string | null): AbortSignal | null {
  const [entry, setEntry] = useState<{ key: string; controller: AbortController } | null>(null);
  if ((entry?.key ?? null) !== key) {
    setEntry(key === null ? null : { key, controller: new AbortController() });
  }
  useLayoutEffect(() => {
    const controller = entry?.controller;
    return () => controller?.abort();
  }, [entry]);
  return entry !== null && entry.key === key && !entry.controller.signal.aborted
    ? entry.controller.signal
    : null;
}
