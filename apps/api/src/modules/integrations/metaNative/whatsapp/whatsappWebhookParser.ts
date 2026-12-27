import { z } from 'zod';
import type { ProviderEvent } from '../../../inbox/provider/providerEvents';
import { mapParts, field } from './whatsappInboundMapper';

const REF = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !value.includes('\0'));
const PHONE = z.string().regex(/^\d{1,32}$/);
const CONTACT = z.object({
  wa_id: PHONE.optional(),
  user_id: REF.optional(),
  parent_user_id: REF.optional(),
});
const MESSAGE = z.looseObject({
  id: REF,
  type: z.string(),
  from: PHONE.optional(),
  to: PHONE.optional(),
  timestamp: z
    .string()
    .regex(/^\d{1,12}$/)
    .optional(),
  from_user_id: REF.optional(),
  from_parent_user_id: REF.optional(),
  to_user_id: REF.optional(),
  to_parent_user_id: REF.optional(),
});
const VALUE = z.object({
  metadata: z.object({ phone_number_id: REF }),
  contacts: z.array(CONTACT).default([]),
  messages: z.array(MESSAGE).default([]),
  message_echoes: z.array(MESSAGE).default([]),
  statuses: z
    .array(z.object({ id: REF, status: z.string(), errors: z.array(z.unknown()).optional() }))
    .default([]),
});
const ENVELOPE = z.object({
  entry: z.array(
    z.object({ changes: z.array(z.object({ field: z.string(), value: z.unknown() })) })
  ),
});
const STATUS = z.enum(['sent', 'delivered', 'read', 'failed']);

// Bind aliases only to their matching sender, never by array position or display name.
function identity(
  message: z.infer<typeof MESSAGE>,
  contacts: z.infer<typeof CONTACT>[],
  echo: boolean
) {
  const identityRef = echo ? message.to : message.from;
  const matches = identityRef ? contacts.filter((c) => c.wa_id === identityRef) : [];
  const users = new Set([
    echo ? message.to_user_id : message.from_user_id,
    ...matches.map((c) => c.user_id),
  ]);
  const parents = new Set([
    echo ? message.to_parent_user_id : message.from_parent_user_id,
    ...matches.map((c) => c.parent_user_id),
  ]);
  const aliases: { aliasKind: 'bsuid' | 'parent_bsuid'; aliasRef: string }[] = [];
  for (const user_id of users) if (user_id) aliases.push({ aliasKind: 'bsuid', aliasRef: user_id });
  for (const parent_user_id of parents)
    if (parent_user_id) aliases.push({ aliasKind: 'parent_bsuid', aliasRef: parent_user_id });
  return { identityRef, aliases };
}

// Normalize the entire signed batch before handing any item to persistence.
export function parseWhatsapp(body: unknown) {
  const events: ProviderEvent[] = [];
  for (const entry of ENVELOPE.parse(body).entry)
    for (const change of entry.changes) {
      if (!['messages', 'smb_message_echoes'].includes(change.field)) continue;
      const value = VALUE.parse(change.value);
      const route = value.metadata.phone_number_id;
      const echo = change.field === 'smb_message_echoes';
      for (const message of [...value.messages, ...(echo ? value.message_echoes : [])]) {
        if (
          ['reaction', 'ephemeral', 'request_welcome', 'system'].includes(message.type) ||
          (Array.isArray(message.errors) && message.errors.length)
        )
          continue;
        events.push({
          route,
          ref: message.id,
          payload: {
            type: echo ? 'echo_message' : 'inbound_message',
            ...identity(message, value.contacts, echo),
            timestamp: message.timestamp ? Number(message.timestamp) * 1000 : undefined,
            parts: mapParts(message, message.type),
          },
        });
      }
      for (const item of value.statuses) {
        const status = STATUS.safeParse(item.status);
        if (!status.success) continue;
        const code = field(item.errors?.[0], 'code');
        const error =
          typeof code === 'number' && Number.isInteger(code) && code >= 0 && code < 1e12
            ? 'provider_' + code
            : 'provider_rejected';
        events.push({
          route,
          ref: item.id,
          payload: {
            type: 'message_status',
            status: status.data,
            error: status.data === 'failed' ? error : undefined,
          },
        });
      }
    }
  return events;
}
