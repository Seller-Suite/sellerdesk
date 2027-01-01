import { useApiClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { authClient } from '@/lib/authClient';

import { getSignOutLifecycle, type SignOutPhase } from '../signOutLifecycle';
import { resolveSessionAuthority } from '../utils';
import { useRootSessionDispatch } from '../rootSessionDispatch';

const idleSnapshot = (): SignOutPhase => 'idle';
const noSubscription = () => () => undefined;

/** Exact current session/client opening for the account menu; no action runs from a retired render. */
export function useGuardedSignOut() {
  const session = authClient.useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const proof = resolveSessionAuthority(session);
  const root = useRootSessionDispatch();
  const dispatchProof = root?.proof;
  const userId = proof.kind === 'signed-in' ? proof.userId : undefined;
  const sessionId = proof.kind === 'signed-in' ? proof.sessionId : undefined;
  const visit = useMemo(
    () => ({ userId, sessionId, client, queryClient, dispatchProof }),
    [userId, sessionId, client, queryClient, dispatchProof]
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
  const matchesRoot =
    dispatchProof?.authority.kind === 'signed-in' &&
    dispatchProof.authority.userId === userId &&
    dispatchProof.authority.sessionId === sessionId;
  const isRootCurrent = () => matchesRoot && root?.isCurrent(dispatchProof) === true;
  // Standalone presentation hosts may still display/open the menu. The SDK boundary itself,
  // however, never dispatches without the actual root's exact event-time proof.
  const isLive = () =>
    Boolean(userId && sessionId && committed.current === visit && (!root || isRootCurrent()));
  const isSdkCurrent = () => isLive() && isRootCurrent();
  const dependencies = {
    isLive: isSdkCurrent,
    send: () => authClient.signOut(),
    // Explicitly bypass Better Auth's cookie cache. A failed/partial read cannot confirm logout.
    readSession: () => authClient.getSession({ query: { disableCookieCache: true } }),
    onConfirmed: () => queryClient.clear(),
    refreshSession: () => {
      void Promise.resolve()
        .then(() => {
          if (isSdkCurrent()) return session.refetch();
        })
        .catch(() => undefined);
    },
  };

  return {
    user: proof.kind === 'signed-in' && (!root || matchesRoot) ? session.data?.user : undefined,
    phase,
    visit,
    isLive,
    signOut: async () => {
      if (!lifecycle || !isSdkCurrent() || lifecycle.snapshot() !== 'idle') return false;
      await lifecycle.signOut(dependencies);
      return isSdkCurrent() && lifecycle.snapshot() === 'confirmed';
    },
    reconcile: async () => {
      if (!lifecycle || !isSdkCurrent() || !['unknown', 'confirmed'].includes(lifecycle.snapshot()))
        return false;
      await lifecycle.reconcile(dependencies);
      return isSdkCurrent() && lifecycle.snapshot() === 'confirmed';
    },
  };
}
