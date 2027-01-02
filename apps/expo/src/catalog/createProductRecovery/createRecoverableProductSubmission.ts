import { ApiError } from '@repo/api-client';
import {
  createProductInputSchema,
  operationRecoveryResponseSchema,
  workspaceListItemSchema,
  type OperationRecoveryToken,
  type OperationRecoveryResponse,
} from '@repo/contracts';

import { createSecureRecoveryToken } from '../../operationRecovery/crypto';
import type {
  RecoveryOpening,
  RecoveryReceiptReader,
  createDeviceRecoveryStore,
} from '../../operationRecovery/storage';
import { validatedPayload } from '../createProductSubmission/createProductSubmission';
import { PRODUCT_RECOVERY_KIND } from './constants';
import { hashProductCreateRequest } from './productRequestHash';
import type {
  CreateProductRecoveryPort,
  ProductRecoveryCall,
  ProductRecoveryPort,
  RecoverableContext,
  RecoverableInspectResult,
  RecoverableResolveResult,
  RecoverableSubmitResult,
} from './types';

type DeviceStore = ReturnType<typeof createDeviceRecoveryStore>;

type Dependencies = {
  /** Builds the one device slot over the supplied authoritative status reader; null when unsupported. */
  createStore: (
    readReceipt: RecoveryReceiptReader,
    validateReceipt: (
      scope: RecoveryOpening,
      token: OperationRecoveryToken,
      receipt: OperationRecoveryResponse
    ) => boolean
  ) => DeviceStore | null;
  createPort: CreateProductRecoveryPort;
  /** Explicit staged admission, independent of legacy write capability. Default off. */
  isRegisteredDispatchCurrent?: (context: RecoverableContext) => boolean;
  hashRequest?: typeof hashProductCreateRequest;
  createToken?: typeof createSecureRecoveryToken;
};

type Scope = {
  identity: string;
  context: RecoverableContext;
  port: ProductRecoveryPort;
  token: symbol;
  state: 'ready' | 'completed';
  opening: RecoveryOpening;
  recoveryToken?: OperationRecoveryToken;
};

/** The identity of one stored pair, used only in memory. */
function pairKey(token: OperationRecoveryToken) {
  return `${token.operationId}:${token.fingerprint}`;
}

/** A proof of the exact scope for this call; a retired scope can never start or finish a write. */
function sameToken(
  receipt: { operationId: string; fingerprint: string },
  token: OperationRecoveryToken
) {
  return receipt.operationId === token.operationId && receipt.fingerprint === token.fingerprint;
}

/** No legacy product result or replay is accepted as the registered dispatch acknowledgement. */
function isExactDispatchAcknowledgement(
  raw: unknown,
  scope: Scope,
  token: OperationRecoveryToken
): boolean {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const value = raw as Record<string, unknown>;
  return (
    Object.keys(value).sort().join(',') ===
      'ack,fingerprint,kind,memberId,operationId,workspaceId' &&
    value.ack === 'dispatched' &&
    value.operationId === token.operationId &&
    value.fingerprint === token.fingerprint &&
    value.kind === PRODUCT_RECOVERY_KIND &&
    value.memberId === scope.context.memberId &&
    value.workspaceId === scope.context.workspaceId
  );
}

/**
 * One owner across form opens. Only an encrypted operation id and fingerprint pair is kept on the device;
 * the request body lives in memory for the open that typed it. A slot that is occupied, unreadable or whose
 * outcome is not authoritatively terminal blocks every new create. Only the server's `committed` or
 * `definitive_not_committed` answer for the exact pair releases the slot, so a lost response, restart,
 * new tab or failed call can never produce a second product.
 */
export function createRecoverableProductSubmission({
  createStore,
  createPort,
  isRegisteredDispatchCurrent = () => false,
  hashRequest = hashProductCreateRequest,
  createToken = createSecureRecoveryToken,
}: Dependencies) {
  let current: Scope | undefined;
  let flight: AbortController | undefined;
  let busy = false;
  const terminalOpens = new Set<string>();
  // Only an exact committed receipt closes the originating draft as confirmed. The mapping is
  // in memory; a restarted or genuinely new opening has no previous draft to resubmit.
  const committedOpens = new Set<string>();
  const originatingOpens = new Map<
    string,
    Readonly<{ openId: string; token: OperationRecoveryToken }>
  >();
  // A positive registered response is only an in-memory consistency check, never persisted.
  const successfulResponses = new Set<string>();
  const openings = new WeakMap<RecoveryOpening, Scope>();

  function isLive(scope: Scope) {
    try {
      return current === scope && scope.context.isRecoveryCurrent?.() === true;
    } catch {
      return false;
    }
  }

  function canDispatch(scope: Scope, signal?: AbortSignal) {
    try {
      return (
        isLive(scope) &&
        scope.context.writeEnabled &&
        !scope.context.recoveryOnly &&
        isRegisteredDispatchCurrent(scope.context) === true &&
        (!signal || (flight?.signal === signal && !signal.aborted))
      );
    } catch {
      return false;
    }
  }

  /** Pure validator shared by normal synthetic storage and the staged root-owned store.
   * The shared reader must not invoke this controller's SDK reader from inside the device lock. */
  function validateReceipt(
    opening: RecoveryOpening,
    token: OperationRecoveryToken,
    receipt: OperationRecoveryResponse
  ) {
    const scope = current;
    return Boolean(
      scope &&
      isLive(scope) &&
      opening.isCurrent() &&
      opening.userId === scope.context.userId &&
      opening.sessionId === scope.context.sessionId &&
      opening.workspaceId === scope.context.workspaceId &&
      opening.memberId === scope.context.memberId &&
      (opening.kind === undefined || opening.kind === PRODUCT_RECOVERY_KIND) &&
      sameToken(receipt, token) &&
      (receipt.status === 'unknown' ||
        (receipt.kind === PRODUCT_RECOVERY_KIND &&
          receipt.workspaceId === opening.workspaceId &&
          receipt.memberId === opening.memberId &&
          (receipt.status !== 'definitive_not_committed' ||
            !successfulResponses.has(pairKey(token)))))
    );
  }

  // Ask the server about the exact pair; the scope that owns this opening supplies the typed client.
  const readReceipt: RecoveryReceiptReader = async (opening, token) => {
    const scope = openings.get(opening);
    if (!scope || !isLive(scope)) throw new Error('Retired recovery scope.');
    const receipt = operationRecoveryResponseSchema.parse(
      await scope.port.status(callFor(scope, token))
    );
    if (!validateReceipt(opening, token, receipt))
      throw new Error('Inconsistent operation recovery response.');
    return receipt;
  };
  const store = createStore(readReceipt, validateReceipt);

  // Bind one server call to the exact member and workspace of the current scope.
  function callFor(
    scope: Scope,
    token: OperationRecoveryToken,
    signal?: AbortSignal,
    writing = false
  ): ProductRecoveryCall {
    return Object.freeze({
      userId: scope.context.userId,
      sessionId: scope.context.sessionId,
      workspaceId: scope.context.workspaceId,
      memberId: scope.context.memberId,
      kind: PRODUCT_RECOVERY_KIND,
      token: Object.freeze({ ...token }),
      signal,
      isCurrent: () => (writing ? canDispatch(scope, signal) : isLive(scope) && !signal?.aborted),
    });
  }

  // True only for a server echo that registers exactly this pair, kind, workspace and member as pending.
  function isExactPending(receipt: unknown, scope: Scope, token: OperationRecoveryToken) {
    const parsed = operationRecoveryResponseSchema.safeParse(receipt);
    return (
      parsed.success &&
      parsed.data.status === 'pending' &&
      sameToken(parsed.data, token) &&
      parsed.data.kind === PRODUCT_RECOVERY_KIND &&
      parsed.data.workspaceId === scope.context.workspaceId &&
      parsed.data.memberId === scope.context.memberId
    );
  }

  // Retire the private scope and abort any request still in flight; the encrypted pair stays on the device.
  function close() {
    current = undefined;
    flight?.abort();
  }

  // Read the single device slot without exposing its token to the screen.
  async function inspect(scope: Scope): Promise<RecoverableInspectResult> {
    if (!store || !isLive(scope)) return { status: 'unavailable' };
    if (committedOpens.has(scope.context.openId)) return { status: 'completed' };
    const slot = await store.readPending(scope.opening);
    if (!isLive(scope)) return { status: 'unavailable' };
    if (slot.status === 'blocked') return { status: 'unavailable' };
    if (scope.state === 'completed' && slot.status === 'empty') return { status: 'unavailable' };
    if (
      scope.recoveryToken &&
      (slot.status !== 'pending' || !sameToken(slot.token, scope.recoveryToken))
    )
      return { status: 'unavailable' };
    if (slot.status === 'pending') scope.recoveryToken = slot.token;
    return { status: slot.status === 'pending' ? 'pending' : 'clear' };
  }

  // Authoritative terminal recovery: only an exact, current, terminal server answer clears the slot.
  async function resolveExact(
    scope: Scope,
    token: OperationRecoveryToken
  ): Promise<RecoverableResolveResult> {
    if (!store || !isLive(scope)) return { status: 'unavailable' };
    const result = await store.reconcileAndClear(scope.opening, token);
    if (!isLive(scope) || result.status === 'blocked') return { status: 'unavailable' };
    if (result.status === 'resolved') {
      const key = pairKey(token);
      const originatingOpen = originatingOpens.get(key)?.openId;
      originatingOpens.delete(key);
      successfulResponses.delete(key);
      if (scope.recoveryToken && sameToken(scope.recoveryToken, token))
        scope.recoveryToken = undefined;
      if (result.outcome === 'committed') {
        if (originatingOpen !== undefined) {
          committedOpens.add(originatingOpen);
          terminalOpens.add(originatingOpen);
          if (originatingOpen === scope.context.openId) {
            scope.state = 'completed';
            return { status: 'committed', originatingOpen: true };
          }
        }
        return { status: 'committed' };
      }
      return { status: 'discarded' };
    }
    return { status: result.status === 'empty' ? 'unavailable' : result.status };
  }

  async function resolve(scope: Scope): Promise<RecoverableResolveResult> {
    if (!store || !isLive(scope)) return { status: 'unavailable' };
    // Do not let an already completed opening read or clear a later operation's slot.
    if (committedOpens.has(scope.context.openId))
      return { status: 'committed', originatingOpen: true };
    const slot = await store.readPending(scope.opening);
    if (!isLive(scope) || slot.status === 'blocked') return { status: 'unavailable' };
    if (
      scope.recoveryToken &&
      (slot.status !== 'pending' || !sameToken(slot.token, scope.recoveryToken))
    )
      return { status: 'unavailable' };
    if (slot.status === 'empty') return { status: 'clear' };
    scope.recoveryToken = slot.token;
    return resolveExact(scope, slot.token);
  }

  async function isSlotCurrent(scope: Scope, token: OperationRecoveryToken) {
    if (!store || !isLive(scope)) return false;
    const slot = await store.readPending(scope.opening);
    return isLive(scope) && slot.status === 'pending' && sameToken(slot.token, token);
  }

  // The global slot may belong to an unrelated operation. Unknown stays blocked:
  // recovery never prepares a restored or occupied pair, even if it was reserved locally.
  async function discard(scope: Scope): Promise<RecoverableResolveResult> {
    if (!store || !isLive(scope)) return { status: 'unavailable' };
    const slot = await store.readPending(scope.opening);
    if (
      !isLive(scope) ||
      slot.status !== 'pending' ||
      !scope.recoveryToken ||
      !sameToken(slot.token, scope.recoveryToken)
    )
      return { status: 'unavailable' };
    try {
      const receipt = operationRecoveryResponseSchema.parse(
        await scope.port.status(callFor(scope, slot.token))
      );
      if (!isLive(scope) || !sameToken(receipt, slot.token)) return { status: 'unavailable' };
      if (receipt.status === 'unknown') return { status: 'unknown' };
      if (
        receipt.kind !== PRODUCT_RECOVERY_KIND ||
        receipt.workspaceId !== scope.context.workspaceId ||
        receipt.memberId !== scope.context.memberId
      )
        return { status: 'unavailable' };
      if (isExactPending(receipt, scope, slot.token)) {
        if (successfulResponses.has(pairKey(slot.token))) return { status: 'pending' };
        if (!(await isSlotCurrent(scope, slot.token)) || !isLive(scope))
          return { status: 'unavailable' };
        await scope.port.fence(callFor(scope, slot.token));
      }
    } catch {
      return { status: 'unavailable' };
    }
    return resolveExact(scope, slot.token);
  }

  // Validate, register, then write once under one freshly generated pair.
  async function submit(scope: Scope, input: unknown): Promise<RecoverableSubmitResult> {
    if (!isLive(scope)) return { status: 'inactive' };
    if (!store || !canDispatch(scope)) return { status: 'unavailable' };
    if (scope.state !== 'ready') return { status: scope.state };
    if (busy || flight) return { status: 'busy' };
    busy = true;
    const controller = new AbortController();
    flight = controller;
    try {
      const payload = validatedPayload(input as never);
      if (!payload) return { status: 'invalid' };
      const slot = await store.readPending(scope.opening);
      if (!canDispatch(scope, controller.signal)) return { status: 'inactive' };
      if (slot.status === 'blocked') return { status: 'unavailable' };
      if (slot.status === 'pending') {
        if (!scope.recoveryToken) scope.recoveryToken = slot.token;
        return { status: 'reconcile' };
      }
      if (scope.recoveryToken) return { status: 'reconcile' };
      let token: OperationRecoveryToken;
      try {
        const body = createProductInputSchema.parse(JSON.parse(payload));
        const hash = await hashRequest(scope.context.workspaceId, scope.context.memberId, body);
        token = await createToken(PRODUCT_RECOVERY_KIND, hash);
      } catch {
        return { status: 'unavailable' };
      }
      if (!canDispatch(scope, controller.signal)) return { status: 'inactive' };
      const reserved = await store.reserve(
        { ...scope.opening, isCurrent: () => canDispatch(scope, controller.signal) },
        token
      );
      if (reserved.status === 'blocked' || reserved.status === 'reserved') {
        // A failed/retired persistence call can still have written the OS slot. Pin the
        // attempted pair before checking liveness so a same-open remount cannot start again.
        scope.recoveryToken = token;
        originatingOpens.set(pairKey(token), {
          openId: scope.context.openId,
          token: Object.freeze({ ...token }),
        });
      }
      if (!canDispatch(scope, controller.signal)) return { status: 'inactive' };
      if (reserved.status === 'blocked') return { status: 'unavailable' };
      if (reserved.status === 'occupied') {
        const occupied = await store.readPending(scope.opening);
        if (isLive(scope) && occupied.status === 'pending') scope.recoveryToken = occupied.token;
        return { status: 'reconcile' };
      }
      return await register(scope, token, payload, controller.signal);
    } finally {
      busy = false;
      flight = undefined;
    }
  }

  // Register the pair on the server, require an exact pending echo, and only then send the body.
  async function register(
    scope: Scope,
    token: OperationRecoveryToken,
    payload: string,
    signal: AbortSignal
  ): Promise<RecoverableSubmitResult> {
    try {
      if (!(await isSlotCurrent(scope, token)) || !canDispatch(scope, signal))
        return { status: isLive(scope) ? 'reconcile' : 'inactive' };
      const receipt = await scope.port.prepare(callFor(scope, token, signal, true));
      if (!canDispatch(scope, signal)) return { status: 'inactive' };
      if (!isExactPending(receipt, scope, token)) return { status: 'reconcile' };
    } catch {
      // Whether registration happened is unknown; the slot stays until the server answers.
      return isLive(scope) ? { status: 'reconcile' } : { status: 'inactive' };
    }
    try {
      if (!(await isSlotCurrent(scope, token)) || !canDispatch(scope, signal))
        return { status: 'reconcile' };
      const acknowledgement = await scope.port.create({
        ...callFor(scope, token, signal, true),
        payload,
      });
      if (!canDispatch(scope, signal)) return { status: 'inactive' };
      // The transport must be the registered typed create, never legacy replay. Even a
      // successful response is not permission to discard the device pair or infer terminal state.
      scope.state = 'completed';
      terminalOpens.add(scope.context.openId);
      if (!isExactDispatchAcknowledgement(acknowledgement, scope, token))
        return { status: 'reconcile' };
      successfulResponses.add(pairKey(token));
      const resolution = await resolveExact(scope, token).catch(() => undefined);
      if (!isLive(scope)) return { status: 'inactive' };
      return resolution?.status === 'committed' ? { status: 'confirmed' } : { status: 'reconcile' };
    } catch (error) {
      if (!isLive(scope)) return { status: 'inactive' };
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        return { status: 'denied' };
      }
      // An HTTP refusal is not an authoritative terminal receipt. Do not fence automatically.
      if (error instanceof ApiError && [400, 409, 422].includes(error.status)) {
        return { status: 'reconcile' };
      }
      return { status: 'ambiguous' };
    }
  }

  async function runRecovery(
    scope: Scope,
    operation: (scope: Scope) => Promise<RecoverableResolveResult>
  ): Promise<RecoverableResolveResult> {
    if (!isLive(scope) || busy || flight) return { status: 'unavailable' };
    busy = true;
    try {
      return await operation(scope);
    } finally {
      busy = false;
    }
  }

  // Capture only the scope token in retained handlers, never the draft, client or pair.
  function actions(scope: Scope) {
    return {
      inspect: () => inspect(scope),
      resolve: () => runRecovery(scope, resolve),
      discard: () => runRecovery(scope, discard),
      submit: (input: unknown) => submit(scope, input),
      close: () => {
        if (current === scope) close();
      },
    };
  }

  // The host supplies the active selection, server write capability and verified member for each open.
  function sync(context: RecoverableContext | null) {
    if (
      !context ||
      context.active !== true ||
      (context.writeEnabled !== true && context.recoveryOnly !== true) ||
      context.isRecoveryCurrent?.() !== true ||
      !workspaceListItemSchema.shape.id.safeParse(context.workspaceId).success ||
      !workspaceListItemSchema.shape.permissions.safeParse(context.permissions).success ||
      !context.permissions.includes('products.write') ||
      ![context.sessionId, context.userId, context.openId, context.memberId].every(
        (id) => typeof id === 'string' && id.trim()
      )
    ) {
      close();
      return;
    }
    const identity = JSON.stringify([
      context.workspaceId,
      context.sessionId,
      context.userId,
      context.memberId,
      context.openId,
      context.writeEnabled,
      context.recoveryOnly,
      [...context.permissions].sort(),
    ]);
    if (
      current?.identity !== identity ||
      current.context.client !== context.client ||
      current.context.isRecoveryCurrent !== context.isRecoveryCurrent
    ) {
      close();
      // Bind the adapter to the captured actor, original client and live scope, not a mutable lookup.
      let scope: Scope | undefined;
      const isCurrent = () => Boolean(scope && isLive(scope));
      const port = createPort(
        Object.freeze({
          client: context.client,
          userId: context.userId,
          sessionId: context.sessionId,
          workspaceId: context.workspaceId,
          memberId: context.memberId,
          kind: PRODUCT_RECOVERY_KIND,
          isCurrent,
        })
      );
      // Without a typed transport nothing may be reserved or sent, so no scope is opened at all.
      if (!port) return;
      const originating = [...originatingOpens.values()].find(
        (attempt) => attempt.openId === context.openId
      );
      scope = {
        identity,
        context: Object.freeze({ ...context, permissions: [...context.permissions] }),
        port,
        token: Symbol(),
        state: terminalOpens.has(context.openId) ? 'completed' : 'ready',
        // A same-logical-open replacement cannot treat a vanished or replaced slot as a new draft.
        ...(originating ? { recoveryToken: originating.token } : {}),
        opening: {
          userId: context.userId,
          sessionId: context.sessionId,
          workspaceId: context.workspaceId,
          memberId: context.memberId,
          kind: PRODUCT_RECOVERY_KIND,
          isCurrent,
        },
      };
      openings.set(scope.opening, scope);
      current = scope;
    }
    return actions(current!);
  }

  return { sync, isSupported: () => store !== null };
}

export type RecoverableProductOwner = ReturnType<typeof createRecoverableProductSubmission>;
export type RecoverableProductHandle = NonNullable<ReturnType<RecoverableProductOwner['sync']>>;
