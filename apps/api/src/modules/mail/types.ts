export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export type MailConfig = {
  sendingKey: string;
  fromEmail: string;
  fromName: string;
};

/** Account mail kinds that carry a one-time code: email verification and sign-in. */
export type AuthMailKind = 'verification' | 'signIn';
