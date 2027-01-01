import {
  ApiError,
  createIdempotencyKey,
  createWorkspace,
  useApiClient,
  type ApiClient,
} from '@repo/api-client';
import {
  API_ERROR_CODES,
  type CreateWorkspaceRequest,
  type WorkspaceListItem,
} from '@repo/contracts';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';

import { WORKSPACES_QUERY_KEY } from '../constants';

// One opening of the create flow: the seller, session and API client it was opened for, fixed until it is retired.
// A seller change, session change, client change or unmount retires it; nothing started under it can then send or report.
type CreateOpening = {
  userId: string | undefined;
  // null: the caller does not bind a session; undefined: it does, but the session is not known yet.
  sessionId: string | null | undefined;
  client: ApiClient;
  // Undefined only for a standalone hook host. The actual route requires a settled root proof.
  isDispatchCurrent?: () => boolean;
};

// What an opening needs while it is live. It is kept beside the opening, not on it, so the opening itself never changes.
type OpeningLifecycle = { controller: AbortController; retired: boolean };

// Lifecycles by opening. An opening with no lifecycle has not gone live yet (its effect has not run), and counts as not live.
const openingLifecycles = new WeakMap<CreateOpening, OpeningLifecycle>();

/** Reports whether the local opening is still mounted, before examining the actual SDK root. */
function isOpeningMounted(opening: CreateOpening) {
  const lifecycle = openingLifecycles.get(opening);
  return lifecycle !== undefined && !lifecycle.retired;
}

/** Both the local opening and its captured root proof must remain current. */
function isOpeningLive(opening: CreateOpening) {
  return isOpeningMounted(opening) && (opening.isDispatchCurrent?.() ?? true);
}

// What this seller has asked the server to create and has not yet settled. It outlives openings on purpose: a create
// that may have committed must be repeated with the same key and the same details, whatever session or screen repeats it.
type CreateIntent = {
  // The complete request body as first claimed, frozen. Every repeat of this intent sends exactly this body under exactly this key.
  input: Readonly<CreateWorkspaceRequest>;
  fingerprint: string;
  key: string;
  // Requests actually handed to the network for this key. Only the first request can be answered definitively.
  attempts: number;
  flightOpening?: CreateOpening;
};

type CreateWorkspaceSubmission = {
  input: Readonly<CreateWorkspaceRequest>;
  idempotencyKey: string;
  opening: CreateOpening;
  intent: CreateIntent;
};

export type CreateRefusalReason = 'not-ready' | 'offline' | 'busy' | 'halted' | 'stale';

/** Thrown when a create is refused before it is sent, or when its result no longer belongs to the opening that asked for it. */
export class CreateRefusedError extends Error {
  readonly reason: CreateRefusalReason;

  /** Names why the create was refused, so the caller can tell the seller without parsing a message. */
  constructor(reason: CreateRefusalReason) {
    super(`Workspace creation refused: ${reason}.`);
    this.name = 'CreateRefusedError';
    this.reason = reason;
  }
}

// Replies the live POST /api/workspaces gives before it can have created a workspace. Each pair is read from the route:
// requireAuth answers 401 unauthorized; requireJsonBody answers 400 malformed_request; the zod validator and the
// Idempotency-Key check answer 422 validation_failed; and the plan limit answers 403 plan_limit_reached after the
// idempotency replay check and before the workspace insert. Anything else (including 403 forbidden, 409, 429 and
// replies without the error envelope) proves nothing about whether a workspace was created.
const DEFINITIVE_FIRST_REJECTIONS: readonly { status: number; code: string }[] = [
  { status: 400, code: API_ERROR_CODES.MALFORMED_REQUEST },
  { status: 401, code: API_ERROR_CODES.UNAUTHORIZED },
  { status: 403, code: API_ERROR_CODES.PLAN_LIMIT_REACHED },
  { status: 422, code: API_ERROR_CODES.VALIDATION_FAILED },
];

// Unsettled creates by seller. In memory only, never persisted, and shared by every screen of this app session.
const createIntentsByUser = new Map<string, CreateIntent>();

/**
 * Turns the seller-entered create details into one string whatever order their keys were written in, so equal details compare
 * equal. The timezone is sampled from the device, not entered by the seller, so it is left out: a changed device timezone
 * never makes the same business look different (the original body, timezone included, is what is repeated).
 */
function fingerprintInput(input: CreateWorkspaceRequest) {
  return JSON.stringify(
    Object.entries(input)
      .filter(([field, value]) => field !== 'timezone' && value !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  );
}

/** Reports whether a failure is one of the replies proven to come before any workspace could be created. */
function isDefinitiveRejection(error: unknown) {
  return (
    error instanceof ApiError &&
    DEFINITIVE_FIRST_REJECTIONS.some(
      ({ status, code }) => error.status === status && error.code === code
    )
  );
}

/** Forgets an intent once the server has answered it for certain; any other intent for the seller stays. */
function settleIntent(userId: string | undefined, intent: CreateIntent) {
  if (userId !== undefined && createIntentsByUser.get(userId) === intent) {
    createIntentsByUser.delete(userId);
  }
}

/**
 * Sends one create request under its opening, after proving once more, at the moment of dispatch, that the opening is still
 * the current live one for a known seller and session and that the device is online. A press that passed its checks a
 * moment earlier can lose any of them before the request leaves, and nothing is then sent or queued. A rejection settles the
 * intent only when it is the key's first request and a proven pre-write reply; a receipt settles it only once it has been
 * delivered to a live opening.
 */
async function sendCreateWorkspace(
  { input, idempotencyKey, opening, intent }: CreateWorkspaceSubmission,
  getCurrentOpening: () => CreateOpening | undefined
) {
  const signal = openingLifecycles.get(opening)?.controller.signal;
  if (!signal || signal.aborted || !isOpeningMounted(opening) || getCurrentOpening() !== opening) {
    throw new CreateRefusedError('stale');
  }
  if (opening.userId === undefined || opening.sessionId === undefined) {
    throw new CreateRefusedError('not-ready');
  }
  if (!isOpeningLive(opening)) throw new CreateRefusedError('stale');
  if (!onlineManager.isOnline()) throw new CreateRefusedError('offline');
  intent.attempts += 1;
  const isFirstRequest = intent.attempts === 1;
  let outcome: Awaited<ReturnType<typeof createWorkspace>>;
  try {
    outcome = await createWorkspace(opening.client, input, { idempotencyKey, signal });
  } catch (error) {
    // Only the first response of the still-current flight can settle the intent. A retired response body
    // can finish after a successor claimed this same key but before that successor dispatched.
    if (
      isFirstRequest &&
      intent.attempts === 1 &&
      intent.flightOpening === opening &&
      getCurrentOpening() === opening &&
      isOpeningLive(opening) &&
      isDefinitiveRejection(error)
    ) {
      settleIntent(opening.userId, intent);
    }
    throw error;
  }
  return outcome;
}

/**
 * Creates a workspace for one seller, session and API client. Each press is checked before anything is sent: the opening
 * must be current and ready, the device online, nothing else in flight for this seller, and the details the same as any
 * earlier create whose outcome is unknown. The request carries that create's key until the server answers for certain, so
 * a repeat can only ever be recognised, never duplicated. There are no automatic retries and no queued offline sends: a
 * press is one request. Nothing from an opening that has gone is sent, cached or reported.
 */
export function useCreateWorkspace(
  userId: string | undefined,
  sessionId: string | null | undefined,
  onCreated?: (workspaceId: string) => boolean | void
) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const openingRef = useRef<CreateOpening>(undefined);
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const isRootCurrent = root?.isCurrent;
  // The actual root's proof is immutable for this opening, even when the same user/session returns.
  const opening = useMemo<CreateOpening>(
    () => ({
      userId,
      sessionId,
      client,
      isDispatchCurrent: isRootCurrent
        ? () =>
            rootProof?.access?.canUseWorkspace === true &&
            rootProof.authority.kind === 'signed-in' &&
            rootProof.authority.userId === userId &&
            (sessionId === null || rootProof.authority.sessionId === sessionId) &&
            isRootCurrent(rootProof)
        : undefined,
    }),
    [client, userId, sessionId, rootProof, isRootCurrent]
  );

  const mutation = useMutation({
    mutationFn: (submission: CreateWorkspaceSubmission) =>
      sendCreateWorkspace(submission, () => openingRef.current),
    // A create is never retried on its own: the seller repeats it by pressing again.
    retry: false,
    // Never paused or queued while offline; a press is refused when the device is not online, at the press and again at dispatch.
    networkMode: 'always',
    // Publish the acknowledged workspace even if the subsequent list refresh fails.
    onSuccess: async ({ workspace }, { opening: submittedOpening }) => {
      if (!isOpeningLive(submittedOpening) || openingRef.current !== submittedOpening) return;
      const queryKey = [...WORKSPACES_QUERY_KEY, submittedOpening.userId];
      await queryClient.cancelQueries({ queryKey, exact: true });
      // The wait above can span a sign-out or switch; re-check before writing into the cache.
      if (!isOpeningLive(submittedOpening) || openingRef.current !== submittedOpening) return;
      queryClient.setQueryData<WorkspaceListItem[]>(queryKey, (current = []) => [
        ...current.filter(({ id }) => id !== workspace.id),
        workspace,
      ]);
      if (isOpeningLive(submittedOpening) && openingRef.current === submittedOpening) {
        void queryClient.invalidateQueries({ queryKey, exact: true });
      }
    },
  });
  const { mutate: rawMutate, mutateAsync, reset, ...mutationState } = mutation;
  void rawMutate;

  // Makes this opening live, and retires it when the seller, session or client changes or the screen unmounts: its request is aborted and its result dropped.
  // A layout effect, so the swap happens in the same commit as the change, before any queued dispatch can run.
  useLayoutEffect(() => {
    const lifecycle: OpeningLifecycle = { controller: new AbortController(), retired: false };
    openingLifecycles.set(opening, lifecycle);
    openingRef.current = opening;
    return () => {
      lifecycle.retired = true;
      lifecycle.controller.abort();
      if (openingRef.current === opening) openingRef.current = undefined;
      // The previous seller's error or data must not show under the next one.
      reset();
    };
  }, [opening, reset]);

  /** Checks a press against everything that must hold before sending, and claims the seller's single flight; throws a refusal when any check fails. */
  const claimSubmission = useCallback(
    (claimingOpening: CreateOpening, input: CreateWorkspaceRequest) => {
      if (!isOpeningMounted(claimingOpening) || openingRef.current !== claimingOpening) {
        throw new CreateRefusedError('stale');
      }
      const sellerId = claimingOpening.userId;
      if (sellerId === undefined || claimingOpening.sessionId === undefined) {
        throw new CreateRefusedError('not-ready');
      }
      if (!isOpeningLive(claimingOpening)) throw new CreateRefusedError('stale');
      if (!onlineManager.isOnline()) throw new CreateRefusedError('offline');
      const existing = createIntentsByUser.get(sellerId);
      if (existing?.flightOpening && isOpeningLive(existing.flightOpening)) {
        throw new CreateRefusedError('busy');
      }
      const fingerprint = fingerprintInput(input);
      // Only a create that reached the network can have committed; one that never left holds nothing back.
      if (existing && existing.attempts > 0 && existing.fingerprint !== fingerprint) {
        throw new CreateRefusedError('halted');
      }
      const intent =
        existing && existing.fingerprint === fingerprint
          ? existing
          : {
              input: Object.freeze({ ...input }),
              fingerprint,
              key: createIdempotencyKey(),
              attempts: 0,
            };
      intent.flightOpening = claimingOpening;
      createIntentsByUser.set(sellerId, intent);
      return { intent, claimedOpening: claimingOpening };
    },
    []
  );

  /** Sends a create for this form and resolves with the server's receipt, or rejects when the create was refused, failed, or finished for an opening that is gone. */
  const submitCreateWorkspaceAsync = useCallback(
    async (input: CreateWorkspaceRequest, options?: Parameters<typeof mutateAsync>[1]) => {
      const { intent, claimedOpening: submittedOpening } = claimSubmission(opening, input);
      try {
        const outcome = await mutateAsync(
          { input: intent.input, idempotencyKey: intent.key, opening: submittedOpening, intent },
          options
        );
        // The receipt is real, but it must not be reported to a seller, session or client that is no longer the one asking.
        // A receipt nobody was told about settles nothing: the intent stays halted until a live opening receives it.
        if (!isOpeningLive(submittedOpening) || openingRef.current !== submittedOpening) {
          throw new CreateRefusedError('stale');
        }
        // Deliver the acknowledgement to the real route in the same current turn before settling its intent.
        if (onCreated?.(outcome.workspace.id) === false) throw new CreateRefusedError('stale');
        settleIntent(submittedOpening.userId, intent);
        return outcome;
      } finally {
        if (intent.flightOpening === submittedOpening) intent.flightOpening = undefined;
      }
    },
    [claimSubmission, mutateAsync, opening, onCreated]
  );

  // The raw mutate is left out on purpose: it would send without the claim above. Only the guarded mutateAsync is offered.
  return { ...mutationState, reset, mutateAsync: submitCreateWorkspaceAsync };
}
