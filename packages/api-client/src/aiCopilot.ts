import {
  aiCopilotProposalResponseSchema,
  aiCopilotActorRequestSchema,
  aiCopilotActorResponseSchema,
  aiCopilotScopeSchema,
  type AiCopilotProposalResponse,
  type AiCopilotScope,
} from '@repo/contracts';

import { registerRequestDispatchGuard } from './authenticatedFetch';
import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

/** The server answered with a proposal for a different workspace or conversation than the one requested. */
export class AiProposalScopeError extends Error {
  constructor() {
    super('The proposal does not belong to the requested conversation.');
    this.name = 'AiProposalScopeError';
  }
}

type ProposalOptions =
  | { signal?: AbortSignal; expectedMemberId?: string; expectedUserId?: never; isCurrent?: never }
  | {
      signal?: AbortSignal;
      expectedMemberId: string;
      expectedUserId: string;
      isCurrent: () => boolean;
    };

function retired(status?: number): never {
  // A concrete late refusal only reaches the captured caller. Never decode a retired response body.
  if (status !== undefined && [401, 403, 404].includes(status))
    throw new ApiError(status, 'unknown_error', 'Request failed');
  const error = new Error('The assistant request is no longer current.');
  error.name = 'AbortError';
  throw error;
}

/**
 * Asks the server for one draft-only proposal about a conversation. The strict mounted caller supplies
 * its exact expected user, member and current opening predicate. Only that actor-bound route is used.
 * The old member-only endpoint is preserved for staged legacy consumers, never as a strict fallback.
 */
export async function requestAiProposal(
  client: ApiClient,
  scope: AiCopilotScope,
  options: ProposalOptions = {}
): Promise<AiCopilotProposalResponse> {
  const { signal, expectedMemberId, expectedUserId, isCurrent } = options;
  const strict = expectedUserId !== undefined || isCurrent !== undefined;
  if (strict && (!expectedUserId || !expectedMemberId || typeof isCurrent !== 'function'))
    throw new AiProposalScopeError();

  const controller = strict ? new AbortController() : undefined;
  const requestSignal = controller?.signal ?? signal;
  const abort = () => controller?.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const live = () => !requestSignal?.aborted && (!strict || isCurrent?.() === true);
  let release: (() => void) | undefined;
  try {
    if (strict && !live()) retired();
    if (controller) release = registerRequestDispatchGuard(controller.signal, live);
    const param = strict ? aiCopilotScopeSchema.parse(scope) : scope;
    const proposals =
      client.api.workspaces[':workspaceId']['ai-copilot'].conversations[':conversationId']
        .proposals;
    let response;
    try {
      response =
        expectedMemberId === undefined
          ? await proposals.$post({ param }, { init: { signal: requestSignal, cache: 'no-store' } })
          : await proposals['actor-bound'].$post(
              {
                param,
                json: aiCopilotActorRequestSchema.parse({
                  expectedMemberId,
                  ...(strict ? { expectedUserId } : {}),
                }),
              },
              { init: { signal: requestSignal, cache: 'no-store' } }
            );
    } catch (error) {
      if (strict && !live()) retired();
      throw error;
    }
    if (strict && !live()) retired(response.status);
    if (!response.ok) {
      const error = await toApiError(response);
      if (strict && !live()) retired(response.status);
      throw error;
    }
    if (strict && Number(response.status) !== 200) throw new AiProposalScopeError();
    let raw: unknown;
    try {
      raw = await response.json();
    } catch (error) {
      if (strict && !live()) retired(response.status);
      throw error;
    }
    if (strict && !live()) retired(response.status);
    let parsed: AiCopilotProposalResponse;
    if (expectedMemberId === undefined) {
      parsed = aiCopilotProposalResponseSchema.parse(raw);
    } else {
      const { memberId, userId, ...proposal } = aiCopilotActorResponseSchema.parse(raw);
      if (
        memberId.toLowerCase() !== expectedMemberId.toLowerCase() ||
        (strict && userId?.toLowerCase() !== expectedUserId?.toLowerCase())
      ) {
        throw new AiProposalScopeError();
      }
      parsed = proposal;
    }
    if (
      parsed.proposal.scope.workspaceId.toLowerCase() !== scope.workspaceId.toLowerCase() ||
      parsed.proposal.scope.conversationId.toLowerCase() !== scope.conversationId.toLowerCase()
    ) {
      throw new AiProposalScopeError();
    }
    if (strict && !live()) retired(response.status);
    return parsed;
  } finally {
    release?.();
    signal?.removeEventListener('abort', abort);
  }
}
