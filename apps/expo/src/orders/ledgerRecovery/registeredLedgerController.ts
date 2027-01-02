import {
  operationRecoveryResponseSchema,
  recordLedgerEntryInputSchema,
  type OperationRecoveryToken,
  type OperationRecoveryResponse,
  type RecordLedgerEntryInput,
} from '@repo/contracts';

import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import {
  type createDeviceRecoveryStore,
  type RecoveryOpening,
  type RecoveryReceiptReader,
} from '@/operationRecovery/storage';

type Kind = 'payment_record' | 'refund_record';
type Call = Readonly<{
  userId: string;
  sessionId: string;
  workspaceId: string;
  memberId: string;
  token: OperationRecoveryToken;
  kind?: Kind;
  isCurrent: () => boolean;
  signal: AbortSignal;
}>;

export type RegisteredLedgerPort = Readonly<{
  prepare: (call: Call & { kind: Kind }) => Promise<unknown>;
  dispatch: (
    call: Call & { kind: Kind; orderId: string; input: RecordLedgerEntryInput }
  ) => Promise<unknown>;
  status: (call: Call) => Promise<unknown>;
  fence: (call: Call & { kind: Kind }) => Promise<unknown>;
}>;

type Status = 'checking' | 'ready' | 'busy' | 'blocked' | 'committed' | 'discarded' | 'retired';
type Snapshot = Readonly<{ status: Status }>;
const kindFor = (kind: RecordLedgerEntryInput['kind']): Kind =>
  kind === 'payment' ? 'payment_record' : 'refund_record';
const ledgerKind = (kind: string): kind is Kind =>
  kind === 'payment_record' || kind === 'refund_record';
const samePair = (a: OperationRecoveryToken, b: OperationRecoveryToken) =>
  a.operationId === b.operationId && a.fingerprint === b.fingerprint;

/** Mirrors the server's existing canonical ledger request bytes, including UUID case and null reference. */
export function ledgerRequestPreimage(
  workspaceId: string,
  memberId: string,
  orderId: string,
  input: RecordLedgerEntryInput
) {
  return JSON.stringify([
    workspaceId.toLowerCase(),
    memberId.toLowerCase(),
    orderId.toLowerCase(),
    JSON.stringify([input.kind, input.amountMinor, input.method, input.reference ?? null]),
  ]);
}

/** Both staged ledger forms share one controller and the one encrypted device slot.
 * The injected opening must attest the exact root/order/selection/capability lease.
 * Neither legacy request keys nor business payloads are persistent recovery data. */
export function createRegisteredLedgerController({
  opening,
  orderId,
  createStore,
  port,
  canResolveKind,
  canDispatchKind,
  beginFreshDispatch,
  crypto = globalThis.crypto,
}: {
  opening: RecoveryOpening;
  orderId: string;
  /** Required shared root/device guard, preserving an observed missing pair across openings. */
  createStore: (
    reader: RecoveryReceiptReader,
    validateReceipt: (
      scope: RecoveryOpening,
      token: OperationRecoveryToken,
      receipt: OperationRecoveryResponse
    ) => boolean
  ) => ReturnType<typeof createDeviceRecoveryStore> | null;
  port: RegisteredLedgerPort;
  canResolveKind: (kind: Kind) => boolean;
  canDispatchKind: (kind: Kind) => boolean;
  /** Staged actual hook admission, once inside the synchronous submit claim, before reservation. */
  beginFreshDispatch?: (kind: Kind) => Promise<boolean>;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}) {
  const owner = Object.freeze({ ...opening });
  let retired = false;
  let flight: AbortController | null = null;
  let pinned: OperationRecoveryToken | undefined;
  let expectedKind: Kind | undefined;
  let acknowledged = false;
  let snapshot: Snapshot = Object.freeze({ status: 'checking' });
  const listeners = new Set<() => void>();
  const current = (kind?: Kind) => {
    try {
      return !retired && owner.isCurrent() && (kind === undefined || canResolveKind(kind));
    } catch {
      return false;
    }
  };
  const dispatchCurrent = (kind: Kind) => {
    try {
      return current(kind) && canDispatchKind(kind);
    } catch {
      return false;
    }
  };
  const publish = (status: Status) => {
    snapshot = Object.freeze({ status });
    listeners.forEach((listener) => listener());
  };
  const scope: RecoveryOpening = Object.freeze({
    ...owner,
    kind: undefined,
    isCurrent: () => current(expectedKind),
  });
  const call = (
    token: OperationRecoveryToken,
    signal: AbortSignal,
    kind?: Kind,
    writing = false
  ): Call => ({
    userId: owner.userId,
    sessionId: owner.sessionId,
    workspaceId: owner.workspaceId,
    memberId: owner.memberId,
    token,
    ...(kind ? { kind } : {}),
    signal,
    isCurrent: () => (writing && kind ? dispatchCurrent(kind) : current(kind)) && !signal.aborted,
  });
  function exact(answer: unknown, token: OperationRecoveryToken, kind?: Kind) {
    const parsed = operationRecoveryResponseSchema.safeParse(answer);
    if (!parsed.success || parsed.data.status === 'unknown') return null;
    const receipt = parsed.data;
    return samePair(receipt, token) &&
      receipt.workspaceId === owner.workspaceId &&
      receipt.memberId === owner.memberId &&
      ledgerKind(receipt.kind) &&
      (kind === undefined || receipt.kind === kind) &&
      current(receipt.kind) &&
      !(acknowledged && receipt.status === 'definitive_not_committed')
      ? receipt
      : null;
  }
  function exactAck(answer: unknown, token: OperationRecoveryToken, kind: Kind) {
    if (!answer || typeof answer !== 'object') return false;
    const value = answer as Record<string, unknown>;
    return (
      Object.keys(value).sort().join(',') ===
        'ack,fingerprint,kind,memberId,operationId,workspaceId' &&
      value.ack === 'dispatched' &&
      value.operationId === token.operationId &&
      value.fingerprint === token.fingerprint &&
      value.kind === kind &&
      value.workspaceId === owner.workspaceId &&
      value.memberId === owner.memberId &&
      current(kind)
    );
  }
  // A shared root adapter already reads the authenticated receipt once inside its guarded CAS.
  // Validate the exact attestation there without nesting another status request or store read.
  const validateReceipt = (
    scope: RecoveryOpening,
    token: OperationRecoveryToken,
    result: unknown
  ) => {
    if (!flight || !current(expectedKind) || !scope.isCurrent()) return false;
    const receipt = exact(result, token, expectedKind);
    if (!receipt || !ledgerKind(receipt.kind)) return false;
    expectedKind = receipt.kind;
    return true;
  };
  const readReceipt: RecoveryReceiptReader = async (scope, token) => {
    if (!flight || !current(expectedKind)) throw new Error('Retired ledger opening.');
    const result = await port.status(call(token, flight.signal, expectedKind));
    if (!validateReceipt(scope, token, result)) throw new Error('Unconfirmed ledger receipt.');
    return result;
  };
  const store = (() => {
    try {
      return createStore(readReceipt, validateReceipt);
    } catch {
      return null;
    }
  })();

  async function run(work: (signal: AbortSignal) => Promise<Status>) {
    if (flight || !current()) return;
    const claimed = new AbortController();
    flight = claimed;
    publish('busy');
    try {
      const outcome = await work(claimed.signal);
      if (current() && !claimed.signal.aborted) publish(outcome);
      else {
        retired = true;
        publish('retired');
      }
    } catch {
      if (current()) publish('blocked');
      else {
        retired = true;
        publish('retired');
      }
    } finally {
      if (flight === claimed) flight = null;
    }
  }

  async function readPinned() {
    if (!store) return null;
    const slot = await store.readPending(scope);
    if (!current() || slot.status !== 'pending') return null;
    if (pinned && !samePair(pinned, slot.token)) return null;
    pinned = slot.token;
    return pinned;
  }

  async function reconcile(token: OperationRecoveryToken): Promise<Status> {
    if (!store) return 'blocked';
    const result = await store.reconcileAndClear(scope, token);
    if (result.status !== 'resolved') return 'blocked';
    return result.outcome === 'committed' ? 'committed' : 'discarded';
  }

  function inspect() {
    if (snapshot.status !== 'checking') return;
    return run(async () => {
      if (!store) return 'blocked';
      const slot = await store.readPending(scope);
      if (slot.status === 'pending') pinned = slot.token;
      return slot.status === 'empty' && !pinned ? 'ready' : 'blocked';
    });
  }

  function resolve(expected: Snapshot, explicitFence = false) {
    if (snapshot !== expected || expected.status !== 'blocked') return;
    return run(async (signal) => {
      const token = await readPinned();
      if (!token || !current(expectedKind)) return 'blocked';
      if (explicitFence) {
        const receipt = exact(
          await port.status(call(token, signal, expectedKind)),
          token,
          expectedKind
        );
        if (!receipt || !ledgerKind(receipt.kind)) return 'blocked';
        expectedKind = receipt.kind;
        if (receipt.status === 'pending') {
          if (acknowledged) return 'blocked';
          const kind = receipt.kind;
          if (!ledgerKind(kind) || !current(kind) || !(await readPinned())) return 'blocked';
          const answer = await port.fence({ ...call(token, signal, kind), kind });
          if (!exact(answer, token, kind)) return 'blocked';
        }
      }
      return reconcile(token);
    });
  }

  function submit(expected: Snapshot, targetOrderId: string, raw: RecordLedgerEntryInput) {
    if (snapshot !== expected || expected.status !== 'ready' || targetOrderId !== orderId) return;
    const result = recordLedgerEntryInputSchema.safeParse(raw);
    if (!result.success) return;
    const input = result.data;
    const kind = kindFor(input.kind);
    if (!dispatchCurrent(kind)) return;
    return run(async (signal) => {
      if (!store) return 'blocked';
      if (beginFreshDispatch && !(await beginFreshDispatch(kind))) return 'blocked';
      if (!dispatchCurrent(kind) || signal.aborted) return 'blocked';
      if (!crypto?.subtle || typeof crypto.getRandomValues !== 'function') return 'blocked';
      const bytes = new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(
            ledgerRequestPreimage(owner.workspaceId, owner.memberId, orderId, input)
          )
        )
      );
      const legacyHash = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      const token = await createSecureRecoveryToken(kind, legacyHash, crypto);
      if (!dispatchCurrent(kind) || signal.aborted) return 'blocked';
      const writeScope: RecoveryOpening = Object.freeze({
        ...scope,
        kind,
        isCurrent: () => dispatchCurrent(kind),
      });
      const reserved = await store.reserve(writeScope, token);
      if (reserved.status !== 'reserved') return 'blocked';
      pinned = token;
      expectedKind = kind;
      if (!dispatchCurrent(kind) || signal.aborted) return 'blocked';
      const prepare = exact(
        await port.prepare({ ...call(token, signal, kind, true), kind }),
        token,
        kind
      );
      if (prepare?.status !== 'pending' || !dispatchCurrent(kind) || !(await readPinned()))
        return 'blocked';
      if (!dispatchCurrent(kind) || signal.aborted) return 'blocked';
      // An acknowledgement is not a receipt. A lost response keeps the token; no re-dispatch.
      const ack = await port.dispatch({ ...call(token, signal, kind, true), kind, orderId, input });
      if (!exactAck(ack, token, kind)) return 'blocked';
      acknowledged = true;
      return reconcile(token);
    });
  }

  return Object.freeze({
    orderId,
    userId: owner.userId,
    workspaceId: owner.workspaceId,
    isCurrent: current,
    canSubmit: (kind: RecordLedgerEntryInput['kind']) => dispatchCurrent(kindFor(kind)),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    inspect,
    resolve,
    submit,
    retire() {
      retired = true;
      flight?.abort();
      publish('retired');
    },
  });
}
