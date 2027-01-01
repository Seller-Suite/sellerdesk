import { z } from 'zod';

import { PERMISSIONS } from './permissions';

// Preserve the existing quick_replies table's shortcut and character constraints.
export const quickReplyShortcutSchema = z.string().regex(/^[a-z0-9_-]{1,40}$/);
export const quickReplyItemSchema = z.strictObject({
  id: z.uuid(),
  shortcut: quickReplyShortcutSchema,
  body: z
    .string()
    .min(1)
    .refine((value) => Array.from(value).length <= 4000 && !value.includes('\u0000')),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime({ precision: 3 }),
});

/** A body-only private search, carrying the expected actor as a precondition, never a grant. */
export const quickReplyReadRequestSchema = z.strictObject({
  expectedUserId: z.uuid(),
  expectedMemberId: z.uuid(),
  expectedSessionId: z.uuid(),
  search: z.string().trim().max(100).optional(),
  cursor: quickReplyShortcutSchema.optional(),
  limit: z.int().min(1).max(100).default(50),
});

/** Attest the actor whose current permission was checked and the exact private read scope. */
export const quickReplyReadResponseSchema = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.uuid(),
  userId: z.uuid(),
  sessionId: z.uuid(),
  permissions: z
    .array(z.enum(PERMISSIONS))
    .refine((permissions) => permissions.includes('inbox.read')),
  items: z.array(quickReplyItemSchema).max(100),
  nextCursor: quickReplyShortcutSchema.nullable(),
});

export type QuickReplyItem = z.infer<typeof quickReplyItemSchema>;
export type QuickReplyReadRequest = z.input<typeof quickReplyReadRequestSchema>;
export type QuickReplyReadResponse = z.infer<typeof quickReplyReadResponseSchema>;
