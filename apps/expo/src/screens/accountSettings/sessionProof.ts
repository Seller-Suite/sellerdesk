import { useMemo, useSyncExternalStore } from 'react';

import { asRootSessionAtom } from '@/auth/rootSessionAuthority';
import { authClient } from '@/lib/authClient';

import { normalizeEmail, resolveSessionIdentity, type SessionIdentity } from './utils';

/** Exact email/verification state, independently retired even when the root route authority is unchanged. */
export type AccountEmailProof = Readonly<{ identity: SessionIdentity | undefined; epoch: number }>;

function sameIdentity(a: SessionIdentity | undefined, b: SessionIdentity | undefined) {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.userId === b.userId &&
      a.sessionId === b.sessionId &&
      normalizeEmail(a.email) === normalizeEmail(b.email) &&
      a.isEmailVerified === b.isEmailVerified
    )
  );
}

const unavailable: AccountEmailProof = { identity: undefined, epoch: 0 };

/** Observe every SDK event (not only React renders); an A→B→A email or verified-state ABA retires A. */
function createAccountEmailAuthority(atom: ReturnType<typeof asRootSessionAtom>) {
  let current = unavailable;
  const getSnapshot = () => {
    let identity: SessionIdentity | undefined;
    try {
      const raw = atom?.get() as
        | {
            data?: Parameters<typeof resolveSessionIdentity>[0];
            isPending?: boolean;
            isRefetching?: boolean;
            error?: unknown;
          }
        | undefined;
      if (raw?.isPending === false && raw.isRefetching === false && !raw.error)
        identity = resolveSessionIdentity(raw.data);
    } catch {
      // No live proof if the real store cannot be read.
    }
    if (!sameIdentity(identity, current.identity)) current = { identity, epoch: current.epoch + 1 };
    return current;
  };
  return {
    getSnapshot,
    getServerSnapshot: () => unavailable,
    subscribe(notify: () => void) {
      if (!atom) return () => undefined;
      const stop = atom.listen(() => {
        getSnapshot();
        notify();
      });
      getSnapshot();
      return stop;
    },
  };
}

export function useAccountEmailProof(identity: SessionIdentity | undefined) {
  const atom = asRootSessionAtom(authClient.$store?.atoms?.session);
  const store = useMemo(() => createAccountEmailAuthority(atom), [atom]);
  const proof = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return {
    proof,
    matches: proof.identity !== undefined && sameIdentity(proof.identity, identity),
    isCurrent: () =>
      proof.identity !== undefined &&
      sameIdentity(proof.identity, identity) &&
      store.getSnapshot() === proof,
  };
}
