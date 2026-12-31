type SessionRefetch = () => Promise<unknown> | unknown;
type Registration = { refetch: SessionRefetch };

let registration: Registration | null = null;

// Registers a unique visit, even when the same callback is reused by a later mount.
export function registerSessionRefetch(refetch: SessionRefetch): () => void {
  const entry: Registration = { refetch };
  registration = entry;

  return () => {
    if (registration === entry) registration = null;
  };
}

// Captures the current registration: a delayed 401 from an earlier visit cannot refresh its replacement.
// Central transport owners can capture this at dispatch without changing the existing root adapter.
export function captureSessionRecheck(): () => Promise<void> {
  const entry = registration;
  return async () => {
    if (!entry || registration !== entry) return;
    await entry.refetch();
  };
}

// Re-reads the current session after a 401. The API transport owns its existing bounded coalescing/deadline.
export async function recheckSession(): Promise<void> {
  await captureSessionRecheck()();
}
