import { z } from 'zod';

type Recipient = { id: string; email: string };
const resultSchema = z.object({
  data: z.object({ acknowledged: z.literal(true), status: z.literal('processed') }),
});

export function createNovuMailer(
  apiKey: string,
  workflows: { verification: string; passwordReset: string }
) {
  return async (kind: keyof typeof workflows, user: Recipient, url: string) => {
    const response = await fetch('https://api.novu.co/v1/events/trigger', {
      method: 'POST',
      headers: { Authorization: `ApiKey ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        name: workflows[kind],
        to: { subscriberId: user.id, email: user.email },
        payload: kind === 'verification' ? { confirmationLink: url } : { resetLink: url },
      }),
    });

    if (!response.ok || !resultSchema.safeParse(await response.json()).success) {
      throw new Error('Novu did not process the auth email.');
    }
  };
}
