type SessionRefetch = () => Promise<unknown> | unknown;

let refetchSession: SessionRefetch | null = null;

// Registers the function that re-reads the Better Auth session; returns a cleanup that unregisters it.
export function registerSessionRefetch(refetch: SessionRefetch): () => void {
  refetchSession = refetch;

  return () => {
    if (refetchSession === refetch) refetchSession = null;
  };
}

// Re-reads the session after the API answers 401 so an expired session signs the user out of the app.
export async function recheckSession(): Promise<void> {
  await refetchSession?.();
}
