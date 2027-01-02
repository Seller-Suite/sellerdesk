import type { Permission } from '@repo/contracts';

export type LinkedCustomerRead = {
  workspaceId: string;
  userId: string;
  memberId: string;
  sessionId: string;
  sessionToken: string;
  conversationId: string;
  customerId: string;
  permissions: Permission[];
};
