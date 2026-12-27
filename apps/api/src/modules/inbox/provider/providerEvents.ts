import { MESSAGE_KINDS, ALIAS_KINDS } from '@repo/contracts';
import { z } from 'zod';

// Validate again on drain so malformed stored data cannot supply routing or tenant keys.
export const EVENT = z.object({
  route: z.string().min(1),
  ref: z.string().min(1),
  payload: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('message_status'),
      status: z.enum(['sent', 'delivered', 'read', 'failed']),
      error: z
        .string()
        .regex(/^provider_(rejected|\d{1,12})$/)
        .optional(),
    }),
    z.object({
      type: z.enum(['inbound_message', 'echo_message']),
      identityRef: z.string().regex(/^\d+$/).optional(),
      aliases: z.array(z.object({ aliasKind: z.enum(ALIAS_KINDS), aliasRef: z.string() })),
      timestamp: z.number().optional(),
      parts: z.array(z.object({ kind: z.enum(MESSAGE_KINDS), content: z.string() })).min(1),
    }),
  ]),
});
export type ProviderEvent = z.infer<typeof EVENT>;
