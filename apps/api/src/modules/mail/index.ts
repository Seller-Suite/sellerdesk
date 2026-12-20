import { isUndeliverableEmail } from '@repo/contracts';

import { MAILEROO_SEND_URL, MAIL_TIMEOUT_MS, RESULT_SCHEMA } from './constants';
import type { MailConfig, MailMessage } from './types';

let sender: ReturnType<typeof createMailerooMailer> | null | undefined;

/** Configures the shared mail module during API startup. */
export function initializeMail(config?: MailConfig) {
  sender = config ? createMailerooMailer(config) : null;
}

/** Reports whether deployment configuration enables email delivery. */
export function isMailEnabled() {
  return getSender() !== null;
}

/** Sends an email through the configured sender, skipping addresses that can never receive mail. */
export async function sendMail(message: MailMessage) {
  if (isUndeliverableEmail(message.to)) return;
  const mailer = getSender();
  if (!mailer) throw new Error('Email delivery is not configured.');
  await mailer(message);
}

/** Distinguishes a missing startup call from intentionally disabled mail. */
function getSender() {
  if (sender === undefined) throw new Error('Mail module has not been initialized.');
  return sender;
}

/** Only carry fixed diagnostics across the auth logging boundary. */
export class MailDeliveryError extends Error {}

/** Creates a transactional sender for the configured Maileroo domain. */
function createMailerooMailer({ sendingKey, fromEmail, fromName }: MailConfig) {
  // Submit one message and check that Maileroo accepted it.
  return async ({ to, subject, text, html }: MailMessage) => {
    const signal = AbortSignal.timeout(MAIL_TIMEOUT_MS);
    const response = await fetch(MAILEROO_SEND_URL, {
      method: 'POST',
      headers: { 'X-Api-Key': sendingKey, 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        from: { address: fromEmail, display_name: fromName },
        to: [{ address: to }],
        subject,
        plain: text,
        html,
      }),
    }).catch(() => {
      // Never forward a network exception that could include request details.
      throw new MailDeliveryError(signal.aborted ? 'Maileroo timeout' : 'Maileroo network failure');
    });
    // The same deadline covers the response body, even after a successful HTTP status.
    const result: unknown = await response.json().catch(() => {
      if (signal.aborted) throw new MailDeliveryError('Maileroo timeout');
      return null;
    });
    if (response.ok && RESULT_SCHEMA.safeParse(result).success) return;

    // Classify the rejection without logging provider text, addresses or codes.
    const detail =
      result &&
      typeof result === 'object' &&
      'message' in result &&
      typeof result.message === 'string'
        ? result.message
        : '';
    let reason = response.ok ? 'unexpected response' : 'request rejected';
    if (/domain|sender|from address/i.test(detail)) reason = 'sender or domain';
    else if (/api key|sending key|unauthorized/i.test(detail)) reason = 'authentication';
    else if (/quota|limit|credits/i.test(detail)) reason = 'sending limit';
    else if (/recipient|suppression/i.test(detail)) reason = 'recipient restriction';
    throw new MailDeliveryError(`Maileroo HTTP ${response.status} (${reason})`);
  };
}
