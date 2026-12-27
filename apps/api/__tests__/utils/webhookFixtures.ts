import { createHmac } from 'node:crypto';
import { metaNative } from '../../src/modules/integrations/metaNative/metaWebhookVerifier';
import type { InboxProvider } from '../../src/modules/inbox/provider/inboxProvider';
export const PROVIDER = metaNative({
  META_APP_SECRET: 'synthetic-only',
  META_WEBHOOK_VERIFY_TOKEN: 'fixture',
});
export const FAKE: InboxProvider = {
  verifyChallenge: () => false,
  verifyAndParseWebhook: () => [],
};
export const MESSAGE = {
  from: '919999999999',
  id: 'incoming',
  type: 'text',
  text: { body: 'Hello' },
  from_user_id: 'alias',
  access_token: 'canary',
};
// Synthetic, unverified envelope pending SP-01.
export function envelope(route: string, value: object, field = 'messages') {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field, value: { metadata: { phone_number_id: route }, ...value } }] }],
  });
}
// Sign exactly the bytes submitted to Hono.
export function signed(body: string) {
  return {
    method: 'POST',
    body,
    headers: {
      'x-hub-signature-256':
        'sha256=' + createHmac('sha256', 'synthetic-only').update(body).digest('hex'),
    },
  };
}
