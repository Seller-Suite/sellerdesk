import { z } from 'zod';

import { retryMessageInputSchema, sendMessageInputSchema, sendMessageResultSchema } from './inbox';

/** The HTTP session reader attests user and workspace membership, not a client-supplied session id.
 * The SDK separately requires the exact live session receipt at every dispatch boundary. */
const actor = {
  expectedUserId: z.uuid(),
  expectedMemberId: z.uuid(),
};
const attestation = {
  workspaceId: z.uuid(),
  userId: z.uuid(),
  memberId: z.uuid(),
};

export const actorBoundInboxSendPathSchema = z.strictObject({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
});
export const actorBoundInboxRetryPathSchema = actorBoundInboxSendPathSchema.extend({
  messageId: z.uuid(),
});

export const actorBoundInboxSendRequestSchema = z.strictObject({
  ...actor,
  input: sendMessageInputSchema,
});
export const actorBoundInboxRetryRequestSchema = z.strictObject({
  ...actor,
  input: retryMessageInputSchema,
});

const strictNote = sendMessageResultSchema.options[0].strict();
const strictProvider = sendMessageResultSchema.options[1].strict();

export const actorBoundInboxSendResponseSchema = z.strictObject({
  ...attestation,
  clientMessageId: z.uuid(),
  result: z.discriminatedUnion('isPrivate', [strictNote, strictProvider]),
});
export const actorBoundInboxRetryResponseSchema = z.strictObject({
  ...attestation,
  result: strictProvider.extend({ retryEligible: z.literal(false) }),
});
