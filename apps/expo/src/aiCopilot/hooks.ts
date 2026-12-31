import { requestAiProposal, useApiClient } from '@repo/api-client';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';

import { AiCopilotRetiredError } from './utils';

type UseAiProposalOptions = {
  workspaceId: string;
  conversationId: string;
  /** Identifies the authenticated scope; part of the mutation key so nothing is shared across scopes. */
  scopeKey: string;
  /** Reads the live scope at call time: true only while this visit is current and its scope is still the actual one. */
  isLive: () => boolean;
  /** Reads the live generation at call time: true only while this attempt is still the newest one. */
  isAttemptCurrent: (attempt: number) => boolean;
  /** Called when the server refuses the request; the visit latches the refusal. */
  onRefusal: () => void;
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
  conversationId,
  scopeKey,
  isLive,
  isAttemptCurrent,
  onRefusal,
}: UseAiProposalOptions) {
  const client = useApiClient();
  const controllerRef = useRef<AbortController | null>(null);

  // Aborts the request in flight when the panel unmounts.
  useEffect(() => () => controllerRef.current?.abort(), []);

  const mutation = useMutation({
    mutationKey: ['ai-copilot', 'proposal', scopeKey],
    retry: false,
    gcTime: 0,
    mutationFn: async (attempt: number) => {
      if (!isLive() || !isAttemptCurrent(attempt)) {
        throw new AiCopilotRetiredError();
      }
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const response = await requestAiProposal(
        client,
        { workspaceId, conversationId },
        { signal: controller.signal }
      );
      // Accept the answer only for the same live visit, the newest attempt, and one nobody aborted.
      if (!isLive() || !isAttemptCurrent(attempt) || controller.signal.aborted) {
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
  const { reset } = mutation;

  /** Aborts the request in flight and clears the result, so nothing from it is shown later. */
  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    reset();
  }, [reset]);

  return { ...mutation, cancel };
}
