export type MailMessage = {
  workflow: string;
  recipient: { id: string; email: string };
  payload: Record<string, unknown>;
};

/** Account mail kinds that carry a one-time code: email verification and password recovery. */
export type AuthMailKind = 'verification' | 'passwordReset';
