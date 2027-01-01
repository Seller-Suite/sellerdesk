import {
  actorBoundInboxSendRequestSchema,
  actorBoundInboxSendResponseSchema,
  actorBoundInboxRetryRequestSchema,
  actorBoundInboxRetryResponseSchema,
} from '../src';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = { expectedUserId: uuid(1), expectedMemberId: uuid(2) };
const input = { text: 'Note', clientMessageId: uuid(3), isPrivate: true };

it('requires the exact user and member, preserving existing note/template rules', () => {
  expect(actorBoundInboxSendRequestSchema.parse({ ...actor, input }).input).toEqual(input);
  expect(actorBoundInboxSendRequestSchema.safeParse({ input }).success).toBe(false);
  expect(
    actorBoundInboxSendRequestSchema.safeParse({ ...actor, input, sessionId: 'fake' }).success
  ).toBe(false);
  expect(
    actorBoundInboxSendRequestSchema.safeParse({
      ...actor,
      input: { ...input, text: '{{literal}}' },
    }).success
  ).toBe(true);
  expect(
    actorBoundInboxSendRequestSchema.safeParse({
      ...actor,
      input: { ...input, isPrivate: false, text: '{{literal}}' },
    }).success
  ).toBe(false);
  expect(
    actorBoundInboxRetryRequestSchema.safeParse({
      ...actor,
      input: { acknowledgeDuplicate: false },
    }).success
  ).toBe(true);
});

it('does not expose service internals and never accepts a private note as a retry', () => {
  const result = {
    id: uuid(4),
    conversationId: uuid(5),
    isPrivate: true,
    deliveryStatus: null,
    retryEligible: false,
    partialDelivery: false,
    sendAbandoned: false,
  };
  const base = { workspaceId: uuid(6), userId: uuid(1), memberId: uuid(2) };
  expect(
    actorBoundInboxSendResponseSchema.safeParse({
      ...base,
      clientMessageId: input.clientMessageId,
      result,
    }).success
  ).toBe(true);
  expect(
    actorBoundInboxSendResponseSchema.safeParse({
      ...base,
      clientMessageId: input.clientMessageId,
      result: { ...result, requestHash: 'private' },
    }).success
  ).toBe(false);
  expect(actorBoundInboxRetryResponseSchema.safeParse({ ...base, result }).success).toBe(false);
});
