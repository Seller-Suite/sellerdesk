import type {
  Database,
  inboxConversations,
  inboxMessages,
  inboxContactAliases,
} from '@repo/database';
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Conversation = typeof inboxConversations.$inferSelect;
export type Message = typeof inboxMessages.$inferSelect;
export type Receipt = {
  channelId: string;
  identityRef?: string;
  aliases?: Pick<typeof inboxContactAliases.$inferSelect, 'aliasKind' | 'aliasRef'>[];
  providerMessageId: string;
  providerPartIndex?: number;
  providerCreatedAt?: Date;
  origin: 'customer' | 'native_echo';
  kind: Message['kind'];
  content: string;
};
export type Send = {
  conversationId: string;
  memberId: string;
  clientMessageId: string;
  content: string;
} & (
  | { kind: 'text'; isPrivate: boolean }
  | { kind: 'template'; name: string; language: string; params?: string[]; isPrivate: false }
);
export type Command = 'resolve' | 'reopen' | 'flag' | 'unflag' | 'unread' | 'read' | 'arrival';
