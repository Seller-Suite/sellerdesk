export type MailMessage = {
  workflow: string;
  recipient: { id: string; email: string };
  payload: Record<string, unknown>;
};
