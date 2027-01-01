import {
  aiCopilotProposalResponseSchema,
  aiCopilotActorRequestSchema,
  aiCopilotActorResponseSchema,
  type AiCopilotProposalResponse,
  type AiCopilotScope,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** The server answered with a proposal for a different workspace or conversation than the one requested. */
export class AiProposalScopeError extends Error {
  /** Creates the error with a fixed message, so no proposal text is carried along. */
  constructor() {
    super('The proposal does not belong to the requested conversation.');
    this.name = 'AiProposalScopeError';
  }
}

/**
 * Asks the server for one draft-only proposal about a conversation. The server re-checks the session,
 * membership, permissions and conversation; a non-success response throws an ApiError, and a response that
 * names another workspace or conversation is refused. Nothing is sent to the customer or saved.
 */
export async function requestAiProposal(
  client: ApiClient,
  scope: AiCopilotScope,
  { signal, expectedMemberId }: { signal?: AbortSignal; expectedMemberId?: string } = {}
): Promise<AiCopilotProposalResponse> {
  const proposals =
    client.api.workspaces[':workspaceId']['ai-copilot'].conversations[':conversationId'].proposals;
  const response =
    expectedMemberId === undefined
      ? await proposals.$post({ param: scope }, { init: { signal, cache: 'no-store' } })
      : await proposals['actor-bound'].$post(
          { param: scope, json: aiCopilotActorRequestSchema.parse({ expectedMemberId }) },
          { init: { signal, cache: 'no-store' } }
        );
  if (!response.ok) {
    throw await toApiError(response);
  }
  const raw: unknown = await response.json();
  let parsed: AiCopilotProposalResponse;
  if (expectedMemberId === undefined) {
    parsed = aiCopilotProposalResponseSchema.parse(raw);
  } else {
    const { memberId, ...proposal } = aiCopilotActorResponseSchema.parse(raw);
    if (memberId.toLowerCase() !== expectedMemberId.toLowerCase()) {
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
  return parsed;
}
