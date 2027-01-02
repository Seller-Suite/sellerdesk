import {
  canonicalizeCreateOrderInput,
  createManualOrderInputSchema,
  operationRecoveryResponseSchema,
  type CreateManualOrderInput,
  type OperationRecoveryToken,
} from '@repo/contracts';

import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import {
  createDeviceRecoveryStore,
  type RecoveryOpening,
  type RecoveryReceiptReader,
  type RecoveryStorageBackend,
} from '@/operationRecovery/storage';

/** Pin the expected token at the receipt-read boundary, in addition to the store's record CAS.
 * A same-actor successor slot can appear between the caller's read and reconcile. It must not
 * be cleared by an earlier action, even if its own receipt independently became terminal. */
export function createManualOrderRecoveryStore(
  backend: RecoveryStorageBackend,
  readReceipt: RecoveryReceiptReader
) {
  const store = createDeviceRecoveryStore(backend, readReceipt);
  return Object.freeze({
    readPending: store.readPending,
    reserve: store.reserve,
    async reconcileExact(
      opening: RecoveryOpening,
      expected: OperationRecoveryToken,
      requireCommitted = false
    ) {
      const exactStore = createDeviceRecoveryStore(backend, async (scope, token) => {
        if (
          token.operationId !== expected.operationId ||
          token.fingerprint !== expected.fingerprint
        )
          throw new Error('Operation recovery slot changed.');
        const receipt = await readReceipt(scope, token);
        const parsed = operationRecoveryResponseSchema.safeParse(receipt);
        if (requireCommitted && parsed.success && parsed.data.status === 'definitive_not_committed')
          throw new Error('Inconsistent operation recovery response.');
        return receipt;
      });
      return exactStore.reconcileAndClear(opening);
    },
  });
}

type Store = ReturnType<typeof createManualOrderRecoveryStore>;
type Opening = RecoveryOpening & { kind: 'manual_order_create' };
type Guard = Readonly<{ signal: AbortSignal; isCurrent: () => boolean }>;
function samePair(left: OperationRecoveryToken, right: OperationRecoveryToken) {
  return left.operationId === right.operationId && left.fingerprint === right.fingerprint;
}
type Call = Readonly<{
  workspaceId: string;
  memberId: string;
  token: OperationRecoveryToken;
  signal: AbortSignal;
  isCurrent: () => boolean;
}>;

/** No transport exists until the shared typed registered-writer wire contract is approved.
 * The port must bind the exact current root/client, never issue an ordinary legacy create. */
export type RegisteredOrderPort = Readonly<{
  prepare: (call: Call) => Promise<unknown>;
  dispatch: (call: Call & { input: CreateManualOrderInput }) => Promise<unknown>;
  fence: (call: Call) => Promise<unknown>;
}>;

type Answer =
  | { status: 'committed' | 'definitive_not_committed' | 'pending' | 'unknown' }
  | { status: 'clear' | 'blocked' | 'invalid' | 'busy' | 'retired' };

/** Matches the existing legacy server hash bytes including absent/default fulfillment method and UUID casing. */
export function manualOrderRequestPreimage(
  workspaceId: string,
  memberId: string,
  input: CreateManualOrderInput
): string {
  const normalized = {
    ...input,
    customerId: input.customerId.toLowerCase(),
    conversationId: input.conversationId?.toLowerCase(),
    lines: input.lines.map((line) => ({ ...line, variantId: line.variantId.toLowerCase() })),
  };
  return JSON.stringify([
    workspaceId.toLowerCase(),
    memberId.toLowerCase(),
    canonicalizeCreateOrderInput(normalized),
  ]);
}

async function sha256(text: string, crypto: Pick<Crypto, 'subtle'>): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  return Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('');
}

/** The request is tied to one root+selection+member+connection opening. The device slot is global;
 * nothing except the exact current receipt for this operation can clear it. */
export function createRegisteredOrderDispatch({
  opening,
  store,
  port,
  crypto = globalThis.crypto,
  isRegisteredDispatchCurrent = () => false,
}: {
  opening: Opening;
  store: Store;
  port: RegisteredOrderPort;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
  /** Explicit staged admission, independent of legacy write capability. Default off. */
  isRegisteredDispatchCurrent?: () => boolean;
}) {
  const owner = Object.freeze({ ...opening });
  let retired = false;
  let flight: AbortController | null = null;
  let submitted = false;
  let expectedToken: OperationRecoveryToken | null = null;
  let acknowledgedToken: OperationRecoveryToken | null = null;
  let activeGuard: Guard | undefined;
  const authorityCurrent = () => {
    try {
      return !retired && owner.isCurrent();
    } catch {
      return false;
    }
  };
  const current = () => {
    try {
      return (
        authorityCurrent() &&
        (!activeGuard || (!activeGuard.signal.aborted && activeGuard.isCurrent()))
      );
    } catch {
      return false;
    }
  };
  const capturedOpening: Opening = Object.freeze({ ...owner, isCurrent: current });
  function retire() {
    retired = true;
    flight?.abort();
  }
  function canDispatch(signal?: AbortSignal) {
    try {
      return (
        current() &&
        isRegisteredDispatchCurrent() === true &&
        (!signal || (flight?.signal === signal && !signal.aborted))
      );
    } catch {
      return false;
    }
  }
  function call(token: OperationRecoveryToken, signal: AbortSignal, writing = false): Call {
    return {
      workspaceId: owner.workspaceId,
      memberId: owner.memberId,
      token,
      signal,
      isCurrent: () =>
        flight?.signal === signal && !signal.aborted && (writing ? canDispatch(signal) : current()),
    };
  }
  function matching(answer: unknown, token: OperationRecoveryToken) {
    const result = operationRecoveryResponseSchema.safeParse(answer);
    return result.success &&
      result.data.status !== 'unknown' &&
      result.data.operationId === token.operationId &&
      result.data.fingerprint === token.fingerprint &&
      result.data.kind === owner.kind &&
      result.data.workspaceId === owner.workspaceId &&
      result.data.memberId === owner.memberId
      ? result.data
      : null;
  }
  async function inFlight(
    run: (signal: AbortSignal) => Promise<Answer>,
    guard?: Guard
  ): Promise<Answer> {
    if (!current()) return { status: 'retired' };
    if (flight) return { status: 'busy' };
    const controller = new AbortController();
    flight = controller;
    activeGuard = guard;
    const abort = () => controller.abort();
    guard?.signal.addEventListener('abort', abort, { once: true });
    try {
      if (!current()) return { status: 'retired' };
      const result = await run(controller.signal);
      return current() && !controller.signal.aborted ? result : { status: 'retired' };
    } catch {
      return current() ? { status: 'blocked' } : { status: 'retired' };
    } finally {
      guard?.signal.removeEventListener('abort', abort);
      activeGuard = undefined;
      if (flight === controller) flight = null;
    }
  }
  async function inspect(): Promise<Answer> {
    return inFlight(async () => {
      const pending = await store.readPending(capturedOpening);
      if (
        expectedToken &&
        (pending.status !== 'pending' || !samePair(expectedToken, pending.token))
      )
        return { status: 'blocked' };
      if (pending.status === 'pending') expectedToken = pending.token;
      return {
        status: pending.status === 'empty' ? (submitted ? 'unknown' : 'clear') : pending.status,
      };
    });
  }
  async function resolve({ explicitFence = false } = {}, guard?: Guard): Promise<Answer> {
    return inFlight(async (signal) => {
      const pending = await store.readPending(capturedOpening);
      if (!current()) return { status: 'retired' };
      if (
        expectedToken &&
        (pending.status !== 'pending' || !samePair(expectedToken, pending.token))
      )
        return { status: 'blocked' };
      if (pending.status === 'blocked') return { status: 'blocked' };
      if (pending.status === 'empty') return { status: submitted ? 'unknown' : 'clear' };
      expectedToken = pending.token;
      const requireCommitted = !!acknowledgedToken && samePair(acknowledgedToken, pending.token);
      if (explicitFence) {
        // Obtain the exact scoped pending receipt first, never fence a foreign or unknown pair.
        // An observed successful acknowledgement cannot safely be fenced on contradictory status.
        const prior = await store.reconcileExact(capturedOpening, pending.token, requireCommitted);
        if (!current()) return { status: 'retired' };
        if (prior.status === 'resolved') {
          expectedToken = null;
          acknowledgedToken = null;
          submitted = prior.outcome === 'committed';
          return { status: prior.outcome };
        }
        if (prior.status !== 'pending' || requireCommitted)
          return { status: prior.status === 'empty' ? 'unknown' : prior.status };
        const stillPending = await store.readPending(capturedOpening);
        if (
          !current() ||
          stillPending.status !== 'pending' ||
          !samePair(stillPending.token, pending.token)
        )
          return { status: 'blocked' };
        const answer = matching(await port.fence(call(pending.token, signal)), pending.token);
        if (!current()) return { status: 'retired' };
        if (!answer) return { status: 'unknown' };
      }
      const resolved = await store.reconcileExact(capturedOpening, pending.token, requireCommitted);
      if (resolved.status === 'resolved') {
        expectedToken = null;
        acknowledgedToken = null;
        if (resolved.outcome === 'definitive_not_committed') submitted = false;
        else submitted = true;
        return { status: resolved.outcome };
      }
      return { status: resolved.status === 'empty' ? 'unknown' : resolved.status };
    }, guard);
  }
  async function submit(input: CreateManualOrderInput, guard?: Guard): Promise<Answer> {
    return inFlight(async (signal) => {
      if (!canDispatch(signal) || submitted || expectedToken) return { status: 'blocked' };
      const parsed = createManualOrderInputSchema.safeParse(input);
      if (!parsed.success) return { status: 'invalid' };
      if (!crypto?.subtle || typeof crypto.getRandomValues !== 'function')
        return { status: 'blocked' };
      const legacyHash = await sha256(
        manualOrderRequestPreimage(owner.workspaceId, owner.memberId, parsed.data),
        crypto
      );
      const token = await createSecureRecoveryToken(owner.kind, legacyHash, crypto);
      if (!canDispatch(signal)) return { status: 'retired' };
      // Reserve the encrypted device slot before any network. No new submit can overwrite it.
      const reserved = await store.reserve(
        { ...capturedOpening, isCurrent: () => canDispatch(signal) },
        token
      );
      if (reserved.status === 'blocked') {
        // OS persistence may have happened before the failure/retirement. Never treat a
        // subsequently missing record as a fresh operation in this opening.
        expectedToken = token;
        submitted = true;
        return { status: 'blocked' };
      }
      if (reserved.status !== 'reserved') return { status: 'blocked' };
      submitted = true;
      expectedToken = token;
      if (!canDispatch(signal)) return { status: 'retired' };
      const prepared = matching(await port.prepare(call(token, signal, true)), token);
      if (!prepared || prepared.status !== 'pending') return { status: 'unknown' };
      if (!canDispatch(signal)) return { status: 'retired' };
      const pending = await store.readPending(capturedOpening);
      if (!canDispatch(signal)) return { status: 'retired' };
      if (pending.status !== 'pending' || !samePair(pending.token, token))
        return { status: 'blocked' };
      // Never adopt a legacy body, or treat a transport refusal as terminal. Even a successful
      // transport yields only "pending" until the device store verifies the exact server receipt.
      try {
        const raw = await port.dispatch({ ...call(token, signal, true), input: parsed.data });
        if (!canDispatch(signal)) return { status: 'retired' };
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
          const value = raw as Record<string, unknown>;
          if (
            Object.keys(value).sort().join(',') ===
              'ack,fingerprint,kind,memberId,operationId,workspaceId' &&
            value.ack === 'dispatched' &&
            value.kind === owner.kind &&
            value.operationId === token.operationId &&
            value.fingerprint === token.fingerprint &&
            value.workspaceId === owner.workspaceId &&
            value.memberId === owner.memberId
          )
            acknowledgedToken = token;
        }
      } catch {
        if (!current() || signal.aborted) return { status: 'retired' };
        return { status: 'unknown' };
      }
      if (!current() || signal.aborted) return { status: 'retired' };
      const result = await store.reconcileExact(
        capturedOpening,
        token,
        !!acknowledgedToken && samePair(acknowledgedToken, token)
      );
      if (result.status === 'resolved') {
        expectedToken = null;
        acknowledgedToken = null;
        if (result.outcome === 'definitive_not_committed') submitted = false;
        return { status: result.outcome };
      }
      return { status: result.status === 'empty' ? 'unknown' : result.status };
    }, guard);
  }
  return Object.freeze({
    retire,
    inspect,
    resolve,
    submit,
    isCurrent: current,
    matchesScope: (
      scope: Pick<RecoveryOpening, 'userId' | 'sessionId' | 'workspaceId' | 'memberId'>
    ) =>
      authorityCurrent() &&
      scope.userId === owner.userId &&
      scope.sessionId === owner.sessionId &&
      scope.workspaceId === owner.workspaceId &&
      scope.memberId === owner.memberId,
  });
}
