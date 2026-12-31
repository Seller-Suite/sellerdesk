import type { Permission } from '@repo/contracts';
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
// The authenticated session actor behind a write: the real user, the member it acts as and the permissions the
// request claimed. The claim can only narrow what the member's current stored role grants, never widen it.
export type SendActor = { actorUserId: string; permissions: Permission[] };
export type Send = SendActor & {
  conversationId: string;
  memberId: string;
  clientMessageId: string;
  content: string;
} & (
    | { kind: 'text'; isPrivate: boolean }
    | { kind: 'template'; name: string; language: string; params?: string[]; isPrivate: false }
  );
export type Command = 'resolve' | 'reopen' | 'flag' | 'unflag' | 'unread' | 'read' | 'arrival';
export type RetryContent =
  | { kind: 'text'; content: string }
  | { kind: 'template'; name: string; language: string; params: string[] };
export type RetryInput = SendActor & {
  conversationId: string;
  messageId: string;
  memberId: string;
  content?: RetryContent;
  acknowledgeDuplicate: boolean;
};
// Node-free port so the routes that feed the shared client types never import server-only code.
export type OutboundService = {
  /** Whether a sender runs; without one the timeline offers no retry. */
  providerSends: boolean;
  sendMessage(
    workspaceId: string,
    db: Database,
    input: Send
  ): Promise<{ message: Message; replayed: boolean; retryEligible: boolean }>;
  retryMessage(workspaceId: string, db: Database, input: RetryInput): Promise<Message>;
};
// The canonical payload kept on an outbox row until the send is accepted or abandoned.
export type StoredPayload = {
  content?: string;
  name?: string;
  language?: string;
  params?: string[];
};
