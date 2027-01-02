import { z } from 'zod';

import { customerDirectoryDetailSchema } from './customerDirectory';

/** The caller must name the exact customer already linked by the current conversation detail. */
export const inboxLinkedCustomerRequestSchema = z.strictObject({
  expectedUserId: z.uuid(),
  expectedMemberId: z.uuid(),
  expectedSessionId: z.uuid(),
  expectedCustomerId: z.uuid(),
});

export const inboxLinkedCustomerResponseSchema = z.strictObject({
  workspaceId: z.uuid(),
  userId: z.uuid(),
  memberId: z.uuid(),
  sessionId: z.uuid(),
  conversationId: z.uuid(),
  customer: customerDirectoryDetailSchema,
});

export type InboxLinkedCustomerRequest = z.infer<typeof inboxLinkedCustomerRequestSchema>;
export type InboxLinkedCustomerResponse = z.infer<typeof inboxLinkedCustomerResponseSchema>;
