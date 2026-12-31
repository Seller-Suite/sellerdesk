import {
  resolveSessionAuthority,
  resolveSettledRouteAccess,
  type SessionAuthority,
  type SessionAuthorityInput,
} from './utils';
import type { RouteAccess } from './types';

type SessionAtom = { get: () => unknown; listen: (listener: () => void) => () => void };

export type RootSessionProof = {
  authority: SessionAuthority;
  access: RouteAccess | undefined;
  epoch: number;
  identityEpoch: number;
};

const unavailable: RootSessionProof = {
  authority: { kind: 'unsettled' },
  access: undefined,
  epoch: 0,
  identityEpoch: 0,
};

/** Better Auth's actual session atom, also used by the existing OTP confirmation integration. */
export function asRootSessionAtom(value: unknown): SessionAtom | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const atom = value as Partial<SessionAtom>;
  return typeof atom.get === 'function' && typeof atom.listen === 'function'
    ? (atom as SessionAtom)
    : undefined;
}

export function readRootSessionProof(
  value: unknown
): Omit<RootSessionProof, 'epoch' | 'identityEpoch'> {
  if (!value || typeof value !== 'object') return unavailable;
  const snapshot = value as SessionAuthorityInput;
  if (typeof snapshot.isPending !== 'boolean' || typeof snapshot.isRefetching !== 'boolean')
    return unavailable;
  try {
    return {
      authority: resolveSessionAuthority(snapshot),
      access: resolveSettledRouteAccess(snapshot),
    };
  } catch {
    return unavailable;
  }
}

export function sameSessionAuthority(a: SessionAuthority, b: SessionAuthority): boolean {
  if (a.kind !== b.kind) return false;
  return (
    a.kind !== 'signed-in' ||
    (b.kind === 'signed-in' && a.userId === b.userId && a.sessionId === b.sessionId)
  );
}

function sameRouteAccess(a: RouteAccess | undefined, b: RouteAccess | undefined): boolean {
  return (
    a?.canUseWorkspace === b?.canUseWorkspace &&
    a?.canUseAuth === b?.canUseAuth &&
    a?.canUseAdmin === b?.canUseAdmin
  );
}

/**
 * The actual atom supplies a monotonically identified settled opening. Observe every event, not
 * just React commits, so a same-tick A→unsettled→A or A→B→A retires the original authority.
 * No private route authority is inferred if the actual SDK store is unavailable.
 */
export function createRootSessionAuthority(atom: SessionAtom | undefined) {
  let current = unavailable;
  let lastSettled: SessionAuthority | null = null;
  const getSnapshot = () => {
    let raw: unknown;
    try {
      raw = atom?.get();
    } catch {
      raw = undefined;
    }
    const next = readRootSessionProof(raw);
    let identityEpoch = current.identityEpoch;
    if (
      next.authority.kind !== 'unsettled' &&
      (!lastSettled || !sameSessionAuthority(lastSettled, next.authority))
    ) {
      lastSettled = next.authority;
      identityEpoch += 1;
    }
    if (
      !sameSessionAuthority(current.authority, next.authority) ||
      !sameRouteAccess(current.access, next.access)
    ) {
      current = { ...next, epoch: current.epoch + 1, identityEpoch };
    }
    return current;
  };
  return {
    getSnapshot,
    getServerSnapshot: () => unavailable,
    subscribe(listener: () => void) {
      if (!atom) return () => undefined;
      const unlisten = atom.listen(() => {
        getSnapshot();
        listener();
      });
      getSnapshot();
      return unlisten;
    },
  };
}

/**
 * Publishes an exact proof only after the root has committed its preceding retirement.
 * A same-tick readiness ABA must reach a false settled selection commit, even if React
 * never rendered the intermediate SDK snapshot. Keeps the provider identity intact.
 */
export function createRootProofCommitGate(initial: RootSessionProof | undefined) {
  let committed = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => committed,
    getServerSnapshot: () => undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(next: RootSessionProof | undefined) {
      if (committed === next) return;
      committed = next;
      listeners.forEach((listener) => listener());
    },
  };
}
