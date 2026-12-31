import { useApiClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { authClient } from '@/lib/authClient';

import { getSignOutLifecycle, type SignOutPhase } from '../signOutLifecycle';
import { resolveSessionAuthority } from '../utils';

const idleSnapshot = (): SignOutPhase => 'idle';
const noSubscription = () => () => undefined;

/** Exact current session/client opening for the account menu; no action runs from a retired render. */
export function useGuardedSignOut() {
  const session = authClient.useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const proof = resolveSessionAuthority(session);
  const userId = proof.kind === 'signed-in' ? proof.userId : undefined;
  const sessionId = proof.kind === 'signed-in' ? proof.sessionId : undefined;
  const visit = useMemo(
    () => ({ userId, sessionId, client, queryClient }),
    [userId, sessionId, client, queryClient]
  );
  const committed = useRef<typeof visit | null>(null);
  useLayoutEffect(() => {
    committed.current = visit;
    return () => {
      if (committed.current === visit) committed.current = null;
    };
  }, [visit]);

  const lifecycle =
    userId && sessionId ? getSignOutLifecycle(authClient, { userId, sessionId }) : undefined;
  const phase = useSyncExternalStore(
    lifecycle?.subscribe ?? noSubscription,
    lifecycle?.snapshot ?? idleSnapshot,
    lifecycle?.snapshot ?? idleSnapshot
  );
  const isLive = () => Boolean(userId && sessionId && committed.current === visit);
  const dependencies = {
    isLive,
    send: () => authClient.signOut(),
    // Explicitly bypass Better Auth's cookie cache. A failed/partial read cannot confirm logout.
    readSession: () => authClient.getSession({ query: { disableCookieCache: true } }),
    onConfirmed: () => queryClient.clear(),
    refreshSession: () => {
      void Promise.resolve()
        .then(() => {
          if (isLive()) return session.refetch();
        })
        .catch(() => undefined);
    },
  };

  return {
    user: proof.kind === 'signed-in' ? session.data?.user : undefined,
    phase,
    visit,
    isLive,
    signOut: () => lifecycle?.signOut(dependencies),
    reconcile: () => lifecycle?.reconcile(dependencies),
  };
}
