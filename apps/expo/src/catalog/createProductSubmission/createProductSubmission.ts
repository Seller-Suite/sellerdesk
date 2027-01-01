import {
  ApiError,
  createProduct,
  isIdempotencyConflictError,
  isSkuConflictError,
  type CreateProductInput,
} from '@repo/api-client';
import {
  createProductInputSchema,
  IDEMPOTENCY_KEY_PATTERN,
  stableStringify,
  workspaceListItemSchema,
} from '@repo/contracts';

import type { SubmissionContext, SubmissionResult, SubmissionScope } from './types';

/** Preserve exact wire bytes for retries, but do not let serialization silently change the normalized draft. */
export function validatedPayload(input: CreateProductInput) {
  try {
    const original = createProductInputSchema.safeParse(input);
    if (!original.success) return;
    const payload = JSON.stringify(input);
    const serialized = createProductInputSchema.safeParse(JSON.parse(payload));
    if (serialized.success && stableStringify(serialized.data) === stableStringify(original.data)) {
      return payload;
    }
  } catch {
    // No key or transport is used if validation/serialization fails.
    return;
  }
}

/**
 * One owner across form opens. Call sync on each context change and sync(null) on close.
 * After losing an unresolved attempt, replace this owner only after external reconciliation.
 * A completed or denied open stays that way for its openId; another product needs a fresh openId.
 */
export function createProductSubmission(nextKey: () => string) {
  let current: SubmissionScope | undefined;
  let preparing = false;
  let flight: AbortController | undefined;
  let reconciliationRequired = false;
  const usedKeys = new Set<string>();
  // Only opaque open ids are kept: a finished or denied open stays finished across unmount and resync.
  const terminalOpens = new Map<string, 'completed' | 'denied'>();

  // Retire the private snapshot even when the underlying transport ignores cancellation.
  function close() {
    if (current?.attempt) reconciliationRequired = true;
    current = undefined;
    flight?.abort();
  }

  // Remember that this open ended, so closing and resyncing the same open cannot recreate a ready scope.
  function finish(scope: SubmissionScope, state: 'completed' | 'denied') {
    scope.state = state;
    terminalOpens.set(scope.openId, state);
  }

  // Block all fresh writes when the previous outcome cannot safely be determined.
  function reconcile(scope: SubmissionScope): SubmissionResult {
    scope.attempt = undefined;
    reconciliationRequired = true;
    return { status: 'reconcile' };
  }

  // Never treat a refusal on a replay as proof the original request did not commit.
  function failure(scope: SubmissionScope, error: unknown, retry: boolean): SubmissionResult {
    if (isIdempotencyConflictError(error)) return reconcile(scope);
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      finish(scope, 'denied');
      if (retry) return reconcile(scope);
      scope.attempt = undefined;
      return { status: 'denied' };
    }
    if (
      isSkuConflictError(error) ||
      (error instanceof ApiError && [400, 422].includes(error.status))
    ) {
      if (retry) return reconcile(scope);
      scope.attempt = undefined;
      return { status: isSkuConflictError(error) ? 'skuConflict' : 'rejected' };
    }
    return { status: 'ambiguous' };
  }

  // Only a handle from the current open can start or explicitly replay an identical request.
  async function send(
    token: symbol,
    input: CreateProductInput,
    retry: boolean
  ): Promise<SubmissionResult> {
    const scope = current;
    if (!scope || scope.token !== token) return { status: 'inactive' };
    if (reconciliationRequired) return { status: 'reconcile' };
    if (scope.state !== 'ready') return { status: scope.state };
    if (preparing || flight) return { status: 'busy' };
    preparing = true;
    try {
      const payload = validatedPayload(input);
      if (current !== scope) return { status: 'inactive' };
      if (!payload) return { status: 'invalid' };
      if (scope.attempt) {
        if (!retry || scope.attempt.payload !== payload) return { status: 'reconcile' };
      } else {
        if (retry) return { status: 'inactive' };
        let key: string;
        try {
          key = nextKey();
        } catch {
          return { status: 'invalidKey' };
        }
        if (current !== scope) return { status: 'inactive' };
        if (typeof key !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(key) || usedKeys.has(key))
          return { status: 'invalidKey' };
        usedKeys.add(key);
        scope.attempt = { key, payload };
      }
    } finally {
      preparing = false;
    }
    const controller = new AbortController();
    flight = controller;
    try {
      const outcome = await createProduct(
        scope.client,
        scope.workspaceId,
        JSON.parse(scope.attempt.payload),
        {
          idempotencyKey: scope.attempt.key,
          signal: controller.signal,
        }
      );
      if (current !== scope) return { status: 'inactive' };
      scope.attempt = undefined;
      finish(scope, 'completed');
      return { status: 'confirmed', outcome };
    } catch (error) {
      if (current !== scope) return { status: 'inactive' };
      return failure(scope, error, retry);
    } finally {
      flight = undefined;
    }
  }

  // Capture only the open token in retained handlers, never the draft or the API client.
  function actions(token: symbol) {
    return {
      submit: (input: CreateProductInput) => send(token, input, false),
      retry: (input: CreateProductInput) => send(token, input, true),
      close: () => {
        if (current?.token === token) close();
      },
    };
  }

  // The host explicitly supplies both active selection and the separate server write capability.
  function sync(context: SubmissionContext | null) {
    if (
      !context ||
      context.active !== true ||
      context.writeEnabled !== true ||
      !workspaceListItemSchema.shape.id.safeParse(context.workspaceId).success ||
      !workspaceListItemSchema.shape.permissions.safeParse(context.permissions).success ||
      !context.permissions.includes('products.write') ||
      ![context.sessionId, context.userId, context.openId].every(
        (id) => typeof id === 'string' && id.trim()
      )
    ) {
      close();
      return;
    }
    const { client, workspaceId, sessionId, userId, openId, permissions } = context;
    const identity = JSON.stringify([
      workspaceId,
      sessionId,
      userId,
      openId,
      [...permissions].sort(),
    ]);
    if (current?.identity !== identity || current.client !== client) {
      close();
      current = {
        identity,
        client,
        workspaceId,
        openId,
        token: Symbol(),
        state: terminalOpens.get(openId) ?? 'ready',
      };
    }
    return actions(current.token);
  }

  return {
    sync,
    needsReconciliation: () => reconciliationRequired || Boolean(current?.attempt && !flight),
  };
}
