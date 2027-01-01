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
    async reconcileExact(opening: RecoveryOpening, expected: OperationRecoveryToken) {
      const exactStore = createDeviceRecoveryStore(backend, (scope, token) => {
        if (
          token.operationId !== expected.operationId ||
          token.fingerprint !== expected.fingerprint
        )
          throw new Error('Operation recovery slot changed.');
        return readReceipt(scope, token);
      });
      return exactStore.reconcileAndClear(opening);
    },
  });
}

type Store = ReturnType<typeof createManualOrderRecoveryStore>;
type Opening = RecoveryOpening & { kind: 'manual_order_create' };
type Call = Readonly<{
  workspaceId: string;
  memberId: string;
  token: OperationRecoveryToken;
  signal: AbortSignal;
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
}: {
  opening: Opening;
  store: Store;
  port: RegisteredOrderPort;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}) {
  const owner = Object.freeze({ ...opening });
  let retired = false;
  let flight: AbortController | null = null;
  let submitted = false;
  const current = () => {
    try {
      return !retired && owner.isCurrent();
    } catch {
      return false;
    }
  };
  const capturedOpening: Opening = Object.freeze({ ...owner, isCurrent: current });
  function retire() {
    retired = true;
    flight?.abort();
  }
  function call(token: OperationRecoveryToken, signal: AbortSignal): Call {
    return { workspaceId: owner.workspaceId, memberId: owner.memberId, token, signal };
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
  async function inFlight(run: (signal: AbortSignal) => Promise<Answer>): Promise<Answer> {
    if (!current()) return { status: 'retired' };
    if (flight) return { status: 'busy' };
    const controller = new AbortController();
    flight = controller;
    try {
      const result = await run(controller.signal);
      return current() && !controller.signal.aborted ? result : { status: 'retired' };
    } catch {
      return current() ? { status: 'blocked' } : { status: 'retired' };
    } finally {
      if (flight === controller) flight = null;
    }
  }
  async function inspect(): Promise<Answer> {
    return inFlight(async () => {
      const pending = await store.readPending(capturedOpening);
      return {
        status: pending.status === 'empty' ? (submitted ? 'unknown' : 'clear') : pending.status,
      };
    });
  }
  async function resolve({ explicitFence = false } = {}): Promise<Answer> {
    return inFlight(async (signal) => {
      const pending = await store.readPending(capturedOpening);
      if (!current()) return { status: 'retired' };
      if (pending.status === 'blocked') return { status: 'blocked' };
      if (pending.status === 'empty') return { status: submitted ? 'unknown' : 'clear' };
      if (explicitFence) {
        // An explicit seller action only. Never clear from this reply; the store independently
        // reads and compares the exact token, actor, kind and terminal state before its CAS clear.
        const answer = matching(await port.fence(call(pending.token, signal)), pending.token);
        if (!current()) return { status: 'retired' };
        if (!answer) return { status: 'unknown' };
      }
      const resolved = await store.reconcileExact(capturedOpening, pending.token);
      if (resolved.status === 'resolved') {
        if (resolved.outcome === 'definitive_not_committed') submitted = false;
        else submitted = true;
        return { status: resolved.outcome };
      }
      return { status: resolved.status === 'empty' ? 'unknown' : resolved.status };
    });
  }
  async function submit(input: CreateManualOrderInput): Promise<Answer> {
    return inFlight(async (signal) => {
      if (submitted) return { status: 'blocked' };
      const parsed = createManualOrderInputSchema.safeParse(input);
      if (!parsed.success) return { status: 'invalid' };
      if (!crypto?.subtle || typeof crypto.getRandomValues !== 'function')
        return { status: 'blocked' };
      const legacyHash = await sha256(
        manualOrderRequestPreimage(owner.workspaceId, owner.memberId, parsed.data),
        crypto
      );
      const token = await createSecureRecoveryToken(owner.kind, legacyHash, crypto);
      if (!current() || signal.aborted) return { status: 'retired' };
      // Reserve the encrypted device slot before any network. No new submit can overwrite it.
      const reserved = await store.reserve(capturedOpening, token);
      if (reserved.status !== 'reserved') return { status: 'blocked' };
      submitted = true;
      if (!current() || signal.aborted) return { status: 'retired' };
      const prepared = matching(await port.prepare(call(token, signal)), token);
      if (!prepared || prepared.status !== 'pending') return { status: 'unknown' };
      if (!current() || signal.aborted) return { status: 'retired' };
      // Never adopt a legacy body, or treat a transport refusal as terminal. Even a successful
      // transport yields only "pending" until the device store verifies the exact server receipt.
      try {
        await port.dispatch({ ...call(token, signal), input: parsed.data });
      } catch {
        if (!current() || signal.aborted) return { status: 'retired' };
        return { status: 'unknown' };
      }
      if (!current() || signal.aborted) return { status: 'retired' };
      const result = await store.reconcileExact(capturedOpening, token);
      if (result.status === 'resolved') {
        if (result.outcome === 'definitive_not_committed') submitted = false;
        return { status: result.outcome };
      }
      return { status: result.status === 'empty' ? 'unknown' : result.status };
    });
  }
  return Object.freeze({ retire, inspect, resolve, submit, isCurrent: current });
}
