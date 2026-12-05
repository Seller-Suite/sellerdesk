import { isUndeliverableEmail } from '@repo/contracts';

import { NOVU_TIMEOUT_MS, NOVU_TRIGGER_URL, RESULT_SCHEMA } from './constants';
import type { MailMessage } from './types';

let sender: ReturnType<typeof createNovuMailer> | null | undefined;

/** Configures the shared mail module during API startup. */
export function initializeMail(apiKey: string | undefined) {
  sender = apiKey ? createNovuMailer(apiKey) : null;
}

/** Reports whether deployment configuration enables email delivery. */
export function isMailEnabled() {
  return getSender() !== null;
}

/** Sends a workflow email through the configured sender, skipping addresses that can never receive mail. */
export async function sendMail(message: MailMessage) {
  if (isUndeliverableEmail(message.recipient.email)) return;
  const mailer = getSender();
  if (!mailer) throw new Error('Email delivery is not configured.');
  await mailer(message);
}

/** Distinguishes a missing startup call from intentionally disabled mail. */
function getSender() {
  if (sender === undefined) throw new Error('Mail module has not been initialized.');
  return sender;
}

/** Creates a sender for Novu email workflows. */
function createNovuMailer(apiKey: string) {
  // Sends one message to Novu and checks that the workflow was processed.
  return async ({ workflow, recipient, payload }: MailMessage) => {
    const response = await fetch(NOVU_TRIGGER_URL, {
      method: 'POST',
      headers: { Authorization: `ApiKey ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(NOVU_TIMEOUT_MS),
      body: JSON.stringify({
        name: workflow,
        to: { subscriberId: recipient.id, email: recipient.email },
        payload,
      }),
    });

    if (!response.ok || !RESULT_SCHEMA.safeParse(await response.json()).success) {
      throw new Error('Novu did not process the email.');
    }
  };
}
