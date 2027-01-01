import { ApiError } from '@repo/api-client';
import { API_ERROR_CODES } from '@repo/contracts';
import { createContext, useContext, useSyncExternalStore, type PropsWithChildren } from 'react';

import type { InboxVisit, RefusalLatch } from './types';

// Raised instead of returning data when a response arrives after its visit was refused or closed.
export class InboxVisitClosedError extends Error {
  constructor() {
    super('The inbox visit is closed.');
    this.name = 'InboxVisitClosedError';
  }
}

let nextVisitId = 1;

// The refusal state of one identity: who is reading (session, user, workspace, permissions, API client and query cache).
// It outlives any single mount of that identity, so a temporary loss of readiness cannot reopen what a real 401 or 403 closed.
export function createRefusalLatch(): RefusalLatch {
  const listeners = new Set<() => void>();
  let denied = false;
  let provenMember: string | undefined;
  return {
    bindMember(memberId) {
      const normalized = memberId.toLowerCase();
      if (denied || (provenMember && provenMember !== normalized)) return false;
      provenMember = normalized;
      return true;
    },
    isDenied: () => denied,
    // Latches the refusal for the rest of the identity's life; it never clears, so a later success cannot reopen it.
    latchDenied() {
      if (denied) return;
      denied = true;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Starts one visit: one mount of an identity, with its own cache partition (the id) and its own active period. It is inactive
// until its owner registers it with activate(), so nothing can read or write for it before then. The refusal latch is the
// identity's, shared by every mount of that identity, so a refusal that lands late on an older mount closes the current one,
// while a mount of a different identity has a different latch and is never affected.
export function createInboxVisit(
  latch: RefusalLatch = createRefusalLatch(),
  isAuthorityCurrent: () => boolean = () => true
): InboxVisit {
  const listeners = new Set<() => void>();
  let active = false;
  return {
    id: nextVisitId++,
    isDenied: latch.isDenied,
    isRetired: () => !active,
    isOpen: () => active && !latch.isDenied() && isAuthorityCurrent(),
    latchDenied: latch.latchDenied,
    bindMember: latch.bindMember,
    activate() {
      if (active) return;
      active = true;
      listeners.forEach((listener) => listener());
    },
    retire() {
      if (!active) return;
      active = false;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      const unsubscribeLatch = latch.subscribe(listener);
      return () => {
        listeners.delete(listener);
        unsubscribeLatch();
      };
    },
  };
}

// Everything that makes one reader: who is signed in, which workspace and permissions, and which API client and cache serve them.
export type InboxIdentity = {
  client: unknown;
  queryClient: unknown;
  sessionId: string | undefined;
  userId: string | undefined;
  workspaceId: string | undefined;
  canRead: boolean;
  canReply: boolean;
};

const MAX_REMEMBERED_IDENTITIES = 16;

// Remembers the refusal latch of each identity seen, so the same identity always gets the same latch, however many times its
// readiness is lost and regained, and a different identity never shares one. Looking an identity up never removes another,
// and when the memory is full a latch that has not been refused is dropped before one that has.
export function createIdentityRegistry() {
  const entries: { identity: InboxIdentity; latch: RefusalLatch }[] = [];
  const keys = Object.keys as (identity: InboxIdentity) => (keyof InboxIdentity)[];
  return {
    // Returns the latch of this identity, creating one the first time the identity is seen.
    latchFor(identity: InboxIdentity): RefusalLatch {
      const found = entries.find((entry) =>
        keys(identity).every((key) => Object.is(entry.identity[key], identity[key]))
      );
      if (found) return found.latch;
      const latch = createRefusalLatch();
      if (entries.length >= MAX_REMEMBERED_IDENTITIES) {
        const drop = entries.findIndex((entry) => !entry.latch.isDenied());
        entries.splice(drop === -1 ? 0 : drop, 1);
      }
      entries.push({ identity: { ...identity }, latch });
      return latch;
    },
  };
}

// A real refusal: session/access/workspace. The authenticated transport strips a retired 404 body, so a generic 404 is
// ambiguous and must conservatively close this identity; an explicit current thread-not-found code remains local.
export function isRefusalError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 401 || error.status === 403) return true;
  return (
    error.status === 404 &&
    (error.code === API_ERROR_CODES.WORKSPACE_NOT_FOUND || error.code === 'unknown_error')
  );
}

// A thread that does not exist in this workspace; it is scoped to that thread and never closes the whole visit.
export function isThreadNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && !isRefusalError(error);
}

// Runs one request for a visit. A refusal from any response, even one whose query was already retired, latches the visit,
// and a result that lands after the visit was refused or closed is thrown away instead of being returned.
export async function runInVisit<T>(visit: InboxVisit, work: () => Promise<T>): Promise<T> {
  if (!visit.isOpen()) throw new InboxVisitClosedError();
  let result: T;
  try {
    result = await work();
  } catch (error) {
    if (isRefusalError(error)) visit.latchDenied();
    throw error;
  }
  if (!visit.isOpen()) throw new InboxVisitClosedError();
  return result;
}

const InboxVisitContext = createContext<InboxVisit | null>(null);

// Gives the inbox screens the visit they belong to.
export function InboxVisitProvider({ visit, children }: PropsWithChildren<{ visit: InboxVisit }>) {
  return <InboxVisitContext.Provider value={visit}>{children}</InboxVisitContext.Provider>;
}

// Reads the current visit; it throws outside the provider, which would mean an inbox screen was mounted without one.
export function useInboxVisit(): InboxVisit {
  const visit = useContext(InboxVisitContext);
  if (!visit) throw new Error('useInboxVisit must be used inside InboxVisitProvider.');
  return visit;
}

// Tells whether a visit has been registered and not retired, and re-renders the caller the moment that changes.
export function useVisitRegistered(visit: InboxVisit): boolean {
  return useSyncExternalStore(
    visit.subscribe,
    () => !visit.isRetired(),
    () => false
  );
}
