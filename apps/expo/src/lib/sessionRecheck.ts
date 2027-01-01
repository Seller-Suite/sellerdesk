type SessionRefetch = () => Promise<unknown> | unknown;
type Registration = { run: () => Promise<void>; isCurrent: () => boolean };

let registration: Registration | null = null;

// Registers a unique visit, even when the same callback is reused by a later mount.
export function registerSessionRefetch(
  refetch: SessionRefetch,
  isCurrent: () => boolean = () => true
): () => void {
  const entry: Registration = {
    isCurrent,
    run: async () => {
      if (registration !== entry || !entry.isCurrent()) return;
      await refetch();
    },
  };
  registration = entry;

  return () => {
    if (registration === entry) registration = null;
  };
}

// Captures the current registration: a delayed 401 from an earlier visit cannot refresh its replacement.
// A stable per-opening callback lets concurrent current 401s coalesce in the API transport.
export function captureRegisteredSessionRecheck(): (() => Promise<void>) | undefined {
  const entry = registration;
  return entry?.isCurrent() ? entry.run : undefined;
}

export function captureSessionRecheck(): () => Promise<void> {
  return captureRegisteredSessionRecheck() ?? (async () => undefined);
}

// Re-reads the current session after a 401. The API transport owns its existing bounded coalescing/deadline.
export async function recheckSession(): Promise<void> {
  await captureSessionRecheck()();
}
