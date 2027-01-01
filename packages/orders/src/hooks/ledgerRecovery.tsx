import {
  createIdempotentRequestKeys,
  type ApiError,
  type LedgerEntryBody,
  type RecordedLedgerEntry,
} from '@repo/api-client';
import { createContext, useContext, useSyncExternalStore, type PropsWithChildren } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import type { PaymentMethod } from '../constants';
import type { LedgerEntryKind } from '../types';

export type LedgerDraft = {
  amountText: string;
  method: PaymentMethod;
  reference: string;
  clientAmountError: string | null;
  recordedMessage: string | null;
  error: unknown;
  pending: boolean;
};

/** Volatile state only; no private fields or idempotency key are persisted. A sending
 * attempt completes in this store even when its authorized form was unmounted. */
export function createLedgerDraft() {
  let snapshot: LedgerDraft = {
    amountText: '',
    method: 'upi',
    reference: '',
    clientAmountError: null,
    recordedMessage: null,
    error: null,
    pending: false,
  };
  const subscribers = new Set<() => void>();
  const update = (patch: Partial<LedgerDraft>) => {
    snapshot = { ...snapshot, ...patch };
    subscribers.forEach((notify) => notify());
  };
  return {
    keys: createIdempotentRequestKeys(),
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => {
        subscribers.delete(notify);
      };
    },
    update,
    begin() {
      if (snapshot.pending) return false;
      update({ pending: true, error: null, clientAmountError: null, recordedMessage: null });
      return true;
    },
  };
}

export type UnresolvedLedgerEntry = Readonly<{
  kind: LedgerEntryKind;
  orderId: string;
  body: LedgerEntryBody;
  fingerprint: string;
  key: string;
}>;

export function ledgerEntryMatches(
  result: RecordedLedgerEntry,
  expected: UnresolvedLedgerEntry,
  memberId: string
) {
  const { entry } = result;
  return (
    entry.orderId === expected.orderId &&
    entry.kind === expected.kind &&
    entry.amountMinor === expected.body.amountMinor &&
    entry.method === expected.body.method &&
    entry.reference === (expected.body.reference ?? null) &&
    entry.recordedByMemberId === memberId
  );
}

export type OrderLedgerRecovery = ReturnType<typeof createOrderLedgerRecovery>;

/** One registry belongs to a confirmed session/workspace/member visit only. The
 * owner must replace it when that identity changes, never on a transport outage.
 * One unresolved entry (payment OR refund) blocks another operation on that order. */
export function createOrderLedgerRecovery() {
  const drafts = new Map<string, ReturnType<typeof createLedgerDraft>>();
  const refusals = new Map<string, ApiError>();
  const locks = new Map<string, UnresolvedLedgerEntry>();
  const subscribers = new Set<() => void>();
  const notify = () => subscribers.forEach((listener) => listener());
  const keyFor = (target: OrderTarget) =>
    JSON.stringify([
      target.userId,
      target.workspaceId,
      [...target.permissions].sort(),
      target.orderId,
    ]);
  return {
    subscribe(listener: () => void) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    refusal(target: OrderTarget) {
      return refusals.get(keyFor(target)) ?? null;
    },
    refuse(target: OrderTarget, error: ApiError) {
      if (!refusals.has(keyFor(target))) {
        refusals.set(keyFor(target), error);
        notify();
      }
    },
    unresolved(target: OrderTarget) {
      return locks.get(keyFor(target)) ?? null;
    },
    admit(
      target: OrderTarget,
      kind: LedgerEntryKind,
      body: LedgerEntryBody,
      makeKey: () => string
    ): UnresolvedLedgerEntry | null {
      const targetKey = keyFor(target);
      if (refusals.has(targetKey)) return null;
      const fingerprint = JSON.stringify([
        kind,
        target.orderId,
        body.amountMinor,
        body.method,
        body.reference ?? null,
      ]);
      const prior = locks.get(targetKey);
      if (prior) return prior.fingerprint === fingerprint ? prior : null;
      const lock = Object.freeze({
        kind,
        orderId: target.orderId,
        body: Object.freeze({ ...body }),
        fingerprint,
        key: makeKey(),
      });
      locks.set(targetKey, lock);
      notify();
      return lock;
    },
    release(target: OrderTarget, exact: UnresolvedLedgerEntry) {
      const key = keyFor(target);
      if (locks.get(key) === exact) {
        locks.delete(key);
        notify();
      }
    },
    draft(target: OrderTarget, kind: LedgerEntryKind) {
      const key = JSON.stringify([keyFor(target), kind]);
      let existing = drafts.get(key);
      if (!existing) {
        existing = createLedgerDraft();
        drafts.set(key, existing);
      }
      return existing;
    },
  };
}

type Opening = {
  recovery: OrderLedgerRecovery;
  memberId: string;
  /** This predicate captures the exact admitted render, not the current visit. */
  isCurrent: () => boolean;
  subscribe?: (notify: () => void) => () => void;
  reportRefusal: (target: OrderTarget, error: ApiError) => void;
};
const OrderDirectoryOpening = createContext<Opening | null>(null);

/** Used only by the actual admitted Orders directory. Standalone detail behavior is unchanged. */
export function OrderDirectoryOpeningProvider({
  children,
  recovery,
  memberId,
  isCurrent,
  subscribe,
  onReadRefusal,
}: PropsWithChildren<
  Omit<Opening, 'reportRefusal'> & { onReadRefusal: (status: number) => void }
>) {
  return (
    <OrderDirectoryOpening.Provider
      value={{
        recovery,
        memberId,
        isCurrent,
        ...(subscribe ? { subscribe } : {}),
        reportRefusal: (target, error) => {
          recovery.refuse(target, error);
          onReadRefusal(error.status);
        },
      }}
    >
      {children}
    </OrderDirectoryOpening.Provider>
  );
}
export function useOrderDirectoryOpening() {
  return useContext(OrderDirectoryOpening);
}

const noSubscription = () => () => undefined;
const noRefusal = () => null;
export function useDirectoryOrderRefusal(target: OrderTarget, opening: Opening | null) {
  return useSyncExternalStore(
    opening?.recovery.subscribe ?? noSubscription,
    opening ? () => opening.recovery.refusal(target) : noRefusal,
    noRefusal
  );
}
