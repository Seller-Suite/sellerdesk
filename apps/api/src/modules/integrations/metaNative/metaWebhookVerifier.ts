import { verifyHmacSha256Signature } from '../../../webhooks/utils';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Env } from '../../../env/types';
import type { InboxProvider } from '../../inbox/provider/inboxProvider';
import { parseWhatsapp } from './whatsapp/whatsappWebhookParser';

// Compare fixed-length digests even for tokens of unequal byte length.
function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

// Authenticate the original byte stream before decoding or inspecting the envelope.
export function metaNative({
  META_APP_SECRET: secret,
  META_WEBHOOK_VERIFY_TOKEN: expected,
}: Pick<Env, 'META_APP_SECRET' | 'META_WEBHOOK_VERIFY_TOKEN'>): InboxProvider {
  return {
    verifyChallenge(mode, token) {
      return (
        mode === 'subscribe' &&
        !!expected?.trim() &&
        !!token &&
        timingSafeEqual(digest(expected), digest(token))
      );
    },
    verifyAndParseWebhook(source, raw, signature) {
      if (!secret?.trim() || !verifyHmacSha256Signature(raw, secret, signature))
        return 'bad_signature';
      try {
        const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
        if (source === 'instagram') return 'not_ready';
        if (
          !body ||
          typeof body !== 'object' ||
          !('object' in body) ||
          body.object !== 'whatsapp_business_account'
        )
          return 'unsupported_event';
        return parseWhatsapp(body);
      } catch {
        return 'invalid_json';
      }
    },
  };
}
