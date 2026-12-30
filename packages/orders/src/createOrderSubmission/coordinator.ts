import { ApiError, createOrder, type ApiClient } from '@repo/api-client';
import {
  API_ERROR_CODES,
  createManualOrderInputSchema,
  IDEMPOTENCY_KEY_PATTERN,
  publicOrderSchema,
  type CreateManualOrderInput,
} from '@repo/contracts';
import { buildPermissionsKey, isAccessLostError } from '../utils';
import { receiptMatchesInput } from './receipt';
import type { SubmissionRegistry, SubmissionScope, SubmissionState } from './types';

// Capture the authority for one opening without holding a mutable permissions array.
function scopeIdentity(scope: SubmissionScope | null) {
  if (scope?.writeAccess !== true || !scope.permissions.includes('orders.create')) return null;
  const ids = [
    scope.sessionId,
    scope.userId,
    scope.workspaceId,
    scope.customerId,
    scope.selectionId,
    scope.openId,
  ];
  return ids.every((id) => id?.trim())
    ? JSON.stringify([...ids, buildPermissionsKey(scope.permissions)])
    : null;
}

// Keep one coordinator above the editor across openings and session changes.
// Only opaque account, workspace, customer and opening IDs survive an unresolved close.
export function createOrderSubmission() {
  // Each uncertain customer context remembers every opening that left an unverified attempt.
  // The opening index binds the same attempt to its original customer context, so no other
  // customer can reuse that opening until the original customer's outcome is verified.
  const registry: SubmissionRegistry = {
    unresolved: new Map(),
    unresolvedOpenings: new Map(),
    completed: new Set(),
  };
  let closeCurrent: (() => void) | undefined;

  // Replace the visit even when the same customer returns. Forward permission changes to updateScope.
  function open(client: ApiClient, scope: SubmissionScope, generateKey: () => string) {
    closeCurrent?.();
    const visit = createVisit(client, scope, generateKey, registry, release);
    closeCurrent = visit.close;
    return visit;
  }

  // Release the closed visit and its session-bound client.
  function release(close: () => void) {
    if (closeCurrent === close) closeCurrent = undefined;
  }
  return { open };
}

// Bind callbacks, payload and retry authority to this exact visit.
function createVisit(
  client: ApiClient,
  scope: SubmissionScope,
  generateKey: () => string,
  { unresolved, unresolvedOpenings, completed }: SubmissionRegistry,
  release: (close: () => void) => void
) {
  const identity = scopeIdentity(scope);
  const { workspaceId, customerId } = scope;
  // One opening creates at most one order, whatever customer or selection it later shows.
  const opening = JSON.stringify([scope.userId, workspaceId?.toLowerCase(), scope.openId]);
  const context = JSON.stringify([
    scope.userId,
    workspaceId?.toLowerCase(),
    customerId?.toLowerCase(),
  ]);
  // Another customer's unverified attempt in this opening blocks this one and cannot be resolved here.
  function isBlockedByOtherCustomer() {
    const owner = unresolvedOpenings.get(opening);
    return owner !== undefined && owner !== context;
  }
  let state: SubmissionState = {
    status: !identity
      ? 'closed'
      : completed.has(opening)
        ? 'completed'
        : unresolved.has(context) || unresolvedOpenings.has(opening)
          ? 'reconciliationRequired'
          : 'ready',
  };
  let active: AbortController | undefined;
  let pending: { input: CreateManualOrderInput; idempotencyKey: string } | undefined;

  // Drop the private snapshot before abort listeners or late completions can run.
  function close() {
    if (pending) {
      unresolved.set(context, (unresolved.get(context) ?? new Set()).add(opening));
      unresolvedOpenings.set(opening, context);
    }
    state = { status: 'closed' };
    release(close);
    pending = undefined;
    active?.abort();
    active = undefined;
  }

  // Only the current authorised visit can acknowledge an independently verified outcome.
  // A confirmed order ends the visit. No decision dispatches a request.
  // Absence from a page/search is NOT verifiedNotCreated; the caller needs independent evidence.
  function reconcile(result: 'verifiedCreated' | 'verifiedNotCreated') {
    if (state.status !== 'reconciliationRequired' && state.status !== 'uncertain') return;
    if (result !== 'verifiedCreated' && result !== 'verifiedNotCreated') return;
    // Only the customer that made the attempt can verify its outcome.
    if (isBlockedByOtherCustomer()) return;
    pending = undefined;
    const attempts = unresolved.get(context) ?? [];
    unresolved.delete(context);
    for (const attempted of attempts) {
      if (unresolvedOpenings.get(attempted) === context) unresolvedOpenings.delete(attempted);
    }
    if (result === 'verifiedCreated') {
      // The order exists, so every opening that attempted it is finished, not just this one.
      for (const attempted of attempts) completed.add(attempted);
      completed.add(opening);
      close();
    } else state = { status: 'ready' };
  }

  // Permanently invalidate callbacks when this opening loses its authority.
  function updateScope(next: SubmissionScope | null) {
    if (scopeIdentity(next) !== identity) close();
  }

  // Only an explicit retry may repeat the private Zod snapshot. A later refusal
  // cannot tell us whether a previous attempt committed before its response was lost.
  async function send() {
    if (!pending || active) return;
    const retrying = state.status === 'uncertain';
    const controller = new AbortController();
    active = controller;
    state = { status: 'submitting' };
    try {
      const outcome = await createOrder(client, workspaceId, pending.input, {
        idempotencyKey: pending.idempotencyKey,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!pending || !receiptMatchesInput(pending.input, outcome)) {
        state = { status: 'uncertain' };
        return;
      }
      completed.add(opening);
      state = { status: 'created', outcome };
      pending = undefined;
    } catch (error) {
      if (controller.signal.aborted) return;
      // Refusal after an ambiguous attempt cannot establish its outcome. Retire this visit,
      // including its private payload and key, but retain the minimal reconciliation marker.
      if (retrying && isAccessLostError(error)) {
        close();
        return;
      }
      if (
        !retrying &&
        error instanceof ApiError &&
        ([400, 401, 403, 404, 409, 422].includes(error.status) ||
          (error.status === 503 && error.code === API_ERROR_CODES.SERVICE_UNAVAILABLE))
      ) {
        state = { status: 'rejected', httpStatus: error.status };
        pending = undefined;
      } else {
        state = { status: 'uncertain' };
      }
    } finally {
      active = undefined;
    }
  }

  // Validate and copy the entire draft before assigning a fresh key.
  async function submit(input: CreateManualOrderInput) {
    if (!['ready', 'invalid', 'keyUnavailable'].includes(state.status)) return;
    if (isBlockedByOtherCustomer()) {
      state = { status: 'reconciliationRequired' };
      return;
    }
    const parsed = createManualOrderInputSchema.safeParse(input);
    if (
      !parsed.success ||
      parsed.data.customerId !== customerId ||
      parsed.data.customerId === '00000000-0000-0000-0000-000000000000' ||
      parsed.data.customerId.toLowerCase() === 'ffffffff-ffff-ffff-ffff-ffffffffffff'
    ) {
      state = { status: 'invalid' };
      return;
    }
    // Reserve the opening before calling out to the injected key source.
    state = { status: 'submitting' };
    let idempotencyKey: string;
    try {
      idempotencyKey = generateKey();
    } catch {
      idempotencyKey = '';
    }
    if (getState().status === 'closed') return;
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      state = { status: 'keyUnavailable' };
      return;
    }
    pending = { input: parsed.data, idempotencyKey };
    return send();
  }

  // Never accept an edited payload for a replay.
  async function retry() {
    if (state.status === 'uncertain') await send();
  }

  // The receipt remains authoritative: callers cannot mutate the stored nested order snapshot.
  function getState(): SubmissionState {
    if (state.status === 'created') {
      return {
        status: 'created',
        outcome: { ...state.outcome, order: publicOrderSchema.parse(state.outcome.order) },
      };
    }
    return { ...state };
  }
  return { getState, submit, retry, close, updateScope, reconcile };
}
