export type MailMessage = {
  workflow: string;
  recipient: { id: string; email: string };
  payload: Record<string, unknown>;
};

/** Account mail kinds that carry a one-time code: email verification and sign-in. */
export type AuthMailKind = 'verification' | 'signIn';
