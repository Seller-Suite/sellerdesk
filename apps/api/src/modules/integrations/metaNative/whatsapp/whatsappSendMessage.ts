import { z } from 'zod';
import type { graphClient } from '../metaGraphClient';

export type WhatsappSendInput = {
  workspaceId: string;
  channelId: string;
  phoneNumberId: string;
  token: string;
  // Validated canonical recipient digits (docs/unified-inbox/03 W5).
  to: string;
  payload:
    | { kind: 'text'; content: string }
    | { kind: 'template'; name: string; language: string; components: unknown[] };
};
export type WhatsappSender = (input: WhatsappSendInput) => Promise<{ providerMessageId: string }>;

const ACCEPTED = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) });
const SLOT = /\{\{\s*(\w+)\s*\}\}/g;

// Report an accepted response without a message id as ambiguous: the request may have been delivered.
function unknownOutcome() {
  return { httpStatus: 200, type: 'graph', safeMessage: 'unknown_outcome' };
}

// Create parameters for each distinct slot in one text, in order of first appearance.
function slotParameters(text: unknown, values: string[]) {
  if (typeof text !== 'string') return [];
  const slots = [...new Set(Array.from(text.matchAll(SLOT), (match) => match[1]!))];
  return slots.map((slot) => {
    const parameter: Record<string, string> = { type: 'text', text: values.shift() ?? '' };
    if (!/^\d+$/.test(slot)) parameter.parameter_name = slot;
    return parameter;
  });
}

// Bind positional parameters to header, body and URL-button components in component order.
export function templateComponents(components: unknown, params: string[]) {
  const values = [...params];
  const result: Record<string, unknown>[] = [];
  for (const component of Array.isArray(components) ? components : []) {
    const type = String(component?.type ?? '').toLowerCase();
    if (type === 'header' || type === 'body') {
      const parameters = slotParameters(component.text, values);
      if (parameters.length) result.push({ type, parameters });
    } else if (type === 'buttons') {
      for (const [index, button] of (component.buttons ?? []).entries()) {
        const parameters = slotParameters(button?.url, values);
        if (parameters.length)
          result.push({ type: 'button', sub_type: 'url', index: String(index), parameters });
      }
    }
  }
  return result;
}

// Build the text or template request body for the Cloud API messages endpoint.
function messageBody(input: WhatsappSendInput) {
  const { payload } = input;
  return payload.kind === 'text'
    ? {
        messaging_product: 'whatsapp',
        to: input.to,
        type: 'text',
        text: { body: payload.content },
      }
    : {
        messaging_product: 'whatsapp',
        to: input.to,
        type: 'template',
        template: {
          name: payload.name,
          language: { code: payload.language },
          components: payload.components,
        },
      };
}

// Send one message through the shared Graph client; the client never retries POSTs.
export function whatsappSendMessage(graph: ReturnType<typeof graphClient>): WhatsappSender {
  return async (input) => {
    const data = await graph({
      method: 'POST',
      endpoint: 'messages',
      workspaceId: input.workspaceId,
      channelId: input.channelId,
      id: input.phoneNumberId,
      token: input.token,
      // A typed blob makes fetch declare JSON without changing the shared client.
      body: new Blob([JSON.stringify(messageBody(input))], { type: 'application/json' }),
    });
    const parsed = ACCEPTED.safeParse(data);
    if (!parsed.success) throw unknownOutcome();
    return { providerMessageId: parsed.data.messages[0]!.id };
  };
}
