type Recipient = { id: string; email: string };

export type Workflows = {
  verification: string;
  passwordReset: string;
};

export type AuthMailer = (kind: keyof Workflows, user: Recipient, url: string) => Promise<void>;
