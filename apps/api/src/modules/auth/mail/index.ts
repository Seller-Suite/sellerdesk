import { NOVU_TIMEOUT_MS, NOVU_TRIGGER_URL, RESULT_SCHEMA } from './constants';
import type { AuthMailer, Workflows } from './types';

/** Creates the auth email sender for the configured Novu workflows. */
export function createNovuMailer(apiKey: string, workflows: Workflows): AuthMailer {
  // Trigger the selected workflow with its recipient and link.
  return async (kind, user, url) => {
    const response = await fetch(NOVU_TRIGGER_URL, {
      method: 'POST',
      headers: { Authorization: `ApiKey ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(NOVU_TIMEOUT_MS),
      body: JSON.stringify({
        name: workflows[kind],
        to: { subscriberId: user.id, email: user.email },
        payload: kind === 'verification' ? { confirmationLink: url } : { resetLink: url },
      }),
    });

    if (!response.ok || !RESULT_SCHEMA.safeParse(await response.json()).success) {
      throw new Error('Novu did not process the auth email.');
    }
  };
}
