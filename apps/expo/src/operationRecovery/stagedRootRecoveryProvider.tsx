import { useApiClient } from '@repo/api-client';
import type { OperationRecoveryKind } from '@repo/contracts';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import { createSettingsRouteConnection } from '@/settings/readAuthority';

import type { RootRecoveryOpening } from './rootRecoveryOpening';
import { createSharedRootRecoveryAdapter } from './sharedRootRecoveryAdapter';

type Shared = NonNullable<ReturnType<typeof createSharedRootRecoveryAdapter>>;

/** No production source supplies this admission. Each observed transition must publish a new,
 * immutable snapshot (including an A→off→A transition). Resolution and new writes are separate. */
export type StagedRecoveryAdmissionSnapshot = Readonly<{
  phase: 'resolution-only' | 'registered-writes';
  dispatchKinds: readonly OperationRecoveryKind[];
}>;
export type StagedRecoveryAdmission = Readonly<{
  getSnapshot: () => StagedRecoveryAdmissionSnapshot | null;
  subscribe: (notify: () => void) => () => void;
}>;
type StagedRootAccess = Readonly<{
  shared: Shared;
  connection: ReturnType<typeof createSettingsRouteConnection>['connection'];
  isStagedCurrent: () => boolean;
  isDispatchCurrent: (kind: OperationRecoveryKind) => boolean;
}>;
const Context = createContext<StagedRootAccess | null>(null);
const unavailable = () => null;
const absent = () => () => undefined;

// Observe every admission event before React can batch its render. Reusing an old snapshot
// object after a gate gap cannot revive an already captured opening.
function createAdmissionLease(source?: StagedRecoveryAdmission) {
  let revision = 0;
  let observed: StagedRecoveryAdmissionSnapshot | null | undefined;
  function read() {
    let next: StagedRecoveryAdmissionSnapshot | null;
    try {
      next = source?.getSnapshot() ?? null;
    } catch {
      next = null;
    }
    if (observed !== next) {
      observed = next;
      revision++;
    }
    return next;
  }
  return {
    read,
    getSnapshot() {
      read();
      return revision;
    },
    subscribe(notify: () => void) {
      return (
        source?.subscribe(() => {
          revision++;
          read();
          notify();
        }) ?? absent()
      );
    },
  };
}

function createCommittedLease() {
  let current: object | null = null;
  const listeners = new Set<() => void>();
  function publish(next: object | null) {
    current = next;
    listeners.forEach((notify) => notify());
  }
  return {
    getSnapshot: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    activate() {
      const lease = {};
      publish(lease);
      return () => {
        if (current === lease) publish(null);
      };
    },
  };
}

export function useStagedRootRecovery() {
  return useContext(Context);
}

/** Explicit staged-only wrapper, deliberately not mounted by the app root or a production route.
 * It derives transport from the actual signed-in root client rather than constructing a parallel
 * auth system. The default common adapter owns one runtime pair guard/ACK set even across root
 * retirement; no read/write/clear is performed just by creating or mounting this provider. */
export function StagedRootRecoveryProvider({
  children,
  admission,
}: PropsWithChildren<{ admission?: StagedRecoveryAdmission }>) {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const transport = root?.transport;
  const native = useNativeConnectionProof();
  const source = useMemo(() => createSettingsRouteConnection(native), [native]);
  const generation = useSyncExternalStore(
    source.connection.subscribe,
    source.connection.getSnapshot,
    unavailable
  );
  useLayoutEffect(() => {
    source.setFocused(true);
    return () => source.setFocused(false);
  }, [source]);

  const admissionLease = useMemo(() => createAdmissionLease(admission), [admission]);
  const admissionRevision = useSyncExternalStore(
    admissionLease.subscribe,
    admissionLease.getSnapshot,
    admissionLease.getSnapshot
  );
  const mode = admissionLease.read();
  const adapter = useMemo(() => {
    if (!transport || transport.client !== client) return null;
    return createSharedRootRecoveryAdapter(transport);
  }, [transport, client]);

  // The registration survives a transient render gap in the same root transport but its exact
  // action lease changes on every committed proof, connection and mode transition. Never reopen
  // an adapter captured from a disconnected or superseded provider mount.
  const registration = useMemo(
    () => ({
      lease: createCommittedLease(),
      root,
      source,
      admission,
      admissionLease,
      admissionRevision,
      mode,
      generation,
      adapter,
    }),
    [root, source, admission, admissionLease, admissionRevision, mode, generation, adapter]
  );
  const committed = useSyncExternalStore(
    registration.lease.subscribe,
    registration.lease.getSnapshot,
    unavailable
  );
  useLayoutEffect(() => registration.lease.activate(), [registration]);

  const access = useMemo<StagedRootAccess | null>(() => {
    const {
      root,
      source,
      admission,
      admissionLease,
      admissionRevision,
      mode,
      generation,
      adapter,
      lease,
    } = registration;
    const proof = root?.proof;
    const authority = proof?.authority;
    if (
      !adapter ||
      !root ||
      authority?.kind !== 'signed-in' ||
      !proof?.access?.canUseWorkspace ||
      !mode ||
      !admission ||
      generation === null ||
      !committed
    )
      return null;
    const phase = mode.phase;
    if (phase !== 'resolution-only' && phase !== 'registered-writes') return null;
    if (!Array.isArray(mode.dispatchKinds)) return null;
    const dispatchKinds = [...mode.dispatchKinds];
    const current = () => {
      try {
        return (
          lease.getSnapshot() === committed &&
          root.isCurrent(proof) &&
          source.connection.getSnapshot() === generation &&
          admissionLease.getSnapshot() === admissionRevision &&
          admissionLease.read() === mode &&
          mode.phase === phase &&
          mode.dispatchKinds.length === dispatchKinds.length &&
          mode.dispatchKinds.every((kind, i) => kind === dispatchKinds[i])
        );
      } catch {
        return false;
      }
    };
    const dispatchCurrent = (kind: OperationRecoveryKind) =>
      current() && phase === 'registered-writes' && dispatchKinds.includes(kind);
    const shared: Shared = Object.freeze({
      open(opening: RootRecoveryOpening, validateReceipt) {
        if (
          !current() ||
          authority.userId !== opening.userId ||
          authority.sessionId !== opening.sessionId
        )
          return null;
        return adapter.open(
          Object.freeze({
            ...opening,
            isCurrent: () => current() && opening.isCurrent(),
            canResolveKind: (kind: OperationRecoveryKind) =>
              current() && opening.canResolveKind(kind),
            canPrepare: () =>
              opening.kind !== undefined && dispatchCurrent(opening.kind) && opening.canPrepare(),
          }),
          validateReceipt
        );
      },
    });
    return Object.freeze({
      shared,
      connection: source.connection,
      isStagedCurrent: current,
      isDispatchCurrent: dispatchCurrent,
    });
  }, [registration, committed]);

  return <Context.Provider value={access}>{children}</Context.Provider>;
}
