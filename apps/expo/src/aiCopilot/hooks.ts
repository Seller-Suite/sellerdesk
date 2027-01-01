import { ApiError, requestAiProposal, useApiClient } from '@repo/api-client';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';

import type { AiCopilotThreadAuthority } from './types';
import { AiCopilotOfflineError, AiCopilotRetiredError } from './utils';

let nextProposalVisitId = 0;

type UseAiProposalOptions = {
  workspaceId: string;
  memberId: string;
  conversationId: string;
  /** Identifies the authenticated scope for late refusal reporting; never stored in the opaque mutation key. */
  scopeKey: string;
  /** Reads the live scope at call time: true only while this visit is current and its scope is still the actual one. */
  isLive: () => boolean;
  /** Reads the live generation at call time: true only while this attempt is still the newest one. */
  isAttemptCurrent: (attempt: number) => boolean;
  /** Called when the server refuses the request; the visit latches the refusal. */
  onRefusal: () => void;
  /** Told with the scope key the request ran under, even after the panel is gone, when the server refuses it. */
  onDenied?: (scopeKey: string, error: ApiError) => void;
  authority?: AiCopilotThreadAuthority;
};

/**
 * Requests one draft-only proposal for the scoped conversation, tagged with the generation of the attempt
 * that asked. A request is dispatched only while the visit is live and the attempt is still current, and its
 * answer is accepted only under the same two conditions and if it was not aborted; otherwise it is dropped as
 * retired. A retained `mutate` or an old request cannot reach the server or the screen after retirement.
 * It is never retried automatically.
 */
export function useAiProposal({
  workspaceId,
  memberId,
  conversationId,
  scopeKey,
  isLive,
  isAttemptCurrent,
  onRefusal,
  onDenied,
  authority,
}: UseAiProposalOptions) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [visitId] = useState(() => ++nextProposalVisitId);
  // Opaque exact opening partition; no session/member/conversation or draft data in the cache key.
  const mutationKey = useMemo(() => ['ai-copilot', 'proposal', visitId] as const, [visitId]);
  const purge = useCallback(() => {
    const cache = queryClient.getMutationCache();
    for (const entry of cache.findAll({ mutationKey, exact: true })) cache.remove(entry);
  }, [queryClient, mutationKey]);
  const controllerRef = useRef<AbortController | null>(null);

  // Abort and purge exact privately owned entries on retirement, before any successor can render.
  useLayoutEffect(
    () => () => {
      controllerRef.current?.abort();
      purge();
    },
    [purge]
  );

  const mutation = useMutation({
    mutationKey,
    retry: false,
    gcTime: 0,
    // Never paused or queued: an offline request is refused below and does not run when the device reconnects.
    networkMode: 'always',
    mutationFn: async (attempt: number) => {
      if (!isLive() || !isAttemptCurrent(attempt)) {
        throw new AiCopilotRetiredError();
      }
      if (!onlineManager.isOnline()) {
        throw new AiCopilotOfflineError();
      }
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const abort = () => controller.abort();
      authority?.signal.addEventListener('abort', abort, { once: true });
      if (authority?.signal.aborted) abort();
      const current = () =>
        !controller.signal.aborted &&
        isLive() &&
        isAttemptCurrent(attempt) &&
        onlineManager.isOnline() &&
        (!authority || authority.isCurrent());
      let response;
      try {
        if (!current()) {
          throw new AiCopilotRetiredError();
        }
        if (!onlineManager.isOnline()) throw new AiCopilotOfflineError();
        response = await requestAiProposal(
          client,
          { workspaceId, conversationId },
          authority
            ? {
                signal: controller.signal,
                expectedMemberId: memberId,
                expectedUserId: authority.userId,
                isCurrent: current,
              }
            : { signal: controller.signal, expectedMemberId: memberId }
        );
      } catch (error) {
        // Reported from here, not from the observer, so a refusal that arrives after the panel is gone still counts.
        if (error instanceof ApiError && isPrivateReadRefusal(error)) {
          onDenied?.(scopeKey, error);
        }
        throw error;
      } finally {
        authority?.signal.removeEventListener('abort', abort);
      }
      // Accept the answer only for the same live visit, the newest attempt, and one nobody aborted.
      if (!current()) {
        throw new AiCopilotRetiredError();
      }
      return response;
    },
    onError: (error) => {
      if (isPrivateReadRefusal(error)) {
        onRefusal();
      }
    },
  });
  const { reset: resetMutation } = mutation;
  const reset = useCallback(() => {
    resetMutation();
    purge();
  }, [resetMutation, purge]);

  /** Aborts the request in flight and clears the result, so nothing from it is shown later. */
  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    reset();
  }, [reset]);

  // A root/child authority loss retires the request and its exact mutation cache synchronously.
  useLayoutEffect(() => {
    if (!authority) return;
    authority.signal.addEventListener('abort', cancel, { once: true });
    if (authority.signal.aborted) cancel();
    return () => authority.signal.removeEventListener('abort', cancel);
  }, [authority, cancel]);

  return { ...mutation, reset, cancel };
}
