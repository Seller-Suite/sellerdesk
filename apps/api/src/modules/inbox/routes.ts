import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  InboxTab,
  cursorSchema,
  inboxConversationDetailSchema,
  inboxConversationListItemSchema,
  inboxCountsSchema,
  timelineItemSchema,
} from '@repo/contracts';
import { workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  WorkspaceContext,
  SessionUserReader,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { command } from './commands';
import { countsForMember, detail, list, timeline } from './queries';
import type { Command } from './types';
import { replyWindow } from './utils';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  onChange?: (hint: {
    workspaceId: string;
    conversationId: string;
    memberId: string;
    action: Command;
  }) => void;
};

// Require canonical base64url before accepting decoded keyset coordinates.
function decode(token: string): unknown {
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.toString('base64url') !== token) return null;
  try {
    return JSON.parse(bytes.toString());
  } catch {
    return null;
  }
}
const key = z.strictObject({ t: z.iso.datetime(), id: z.uuid() });
const page = {
  limit: z
    .string()
    .regex(/^[1-9]\d?$|^100$/)
    .transform(Number)
    .pipe(z.int().max(100))
    .optional(),
};
const boundary = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const filters = z.strictObject({
  ...page,
  tab: z.enum(InboxTab).optional(),
  channelId: z.uuid().optional(),
  q: z
    .string()
    .max(512)
    .refine((value) => !value.includes('\0'))
    .optional(),
  from: boundary.optional(),
  to: boundary.optional(),
  cursor: cursorSchema
    .max(256)
    .refine((token) => key.safeParse(decode(token)).success)
    .optional(),
});
const history = z.strictObject({
  ...page,
  cursor: cursorSchema
    .transform(decode)
    .pipe(
      z.strictObject({
        s: z
          .string()
          .regex(/^[1-9]\d{0,18}$/)
          .transform(BigInt)
          .pipe(z.int64()),
      })
    )
    .optional(),
});

// Interpret calendar days at workspace midnight. Explicit offsets already identify instants.
async function bounds(workspaceId: string, db: Database, from?: string, to?: string) {
  if (![from, to].some((value) => value?.length === 10))
    return { from: from ? new Date(from) : undefined, to: to ? new Date(to) : undefined };
  const instant = (value?: string) =>
    value?.length === 10
      ? sql<string>`${value}::date::timestamp at time zone ${workspaces.timezone}`
      : sql<string>`${value ?? null}::timestamptz`;
  const [row] = await db
    .select({ start: instant(from), end: instant(to) })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!row) throw new Error('not_found');
  return {
    from: row.start ? new Date(row.start) : undefined,
    to: row.end ? new Date(row.end) : undefined,
  };
}

// Translate dates before the public schema strips internal projection fields.
function summary(row: Awaited<ReturnType<typeof detail>>) {
  return inboxConversationListItemSchema.parse({
    ...row.conversation,
    sortAt: row.conversation.sortAt.toISOString(),
    contact: row.contact,
    customer: row.customer,
    channelType: row.channelType,
    unreadCount: row.unreadCount,
  });
}

// Keep provider identifiers, source keys and request hashes off the wire.
function timelineItem(row: Awaited<ReturnType<typeof timeline>>['items'][number]) {
  const seq = row.seq.toString();
  if ('event' in row)
    return timelineItemSchema.parse({
      kind: 'event',
      seq,
      event: { ...row.event, occurredAt: row.event.occurredAt.toISOString() },
    });
  const { message, retryEligible } = row;
  return timelineItemSchema.parse({
    kind: 'message',
    seq,
    message: {
      ...message,
      seq,
      retryEligible,
      content: message.isDeleted ? '' : message.content,
      providerCreatedAt: message.providerCreatedAt.toISOString(),
      deliveryError: message.providerErrorCode ? { code: message.providerErrorCode } : null,
    },
  });
}

// Input errors are distinct from server-side DTO validation failures.
function validate(result: { success: boolean }) {
  if (!result.success) throw new Error('validation_failed');
}

// Mount at / before the broader workspace router, after request ID and CORS.
export function createInboxRoutes({
  db,
  getSessionUser,
  findMembership,
  onChange = () => undefined,
}: Dependencies) {
  const read = requirePermission('inbox.read');
  const reply = requirePermission('inbox.reply');
  const thread = '/conversations/:conversationId';
  // Notify only after the transaction has committed.
  async function run(c: Context<WorkspaceContext>, action: Command, through?: string) {
    const { workspaceId, memberId } = c.get('workspace');
    const conversationId = c.req.param('conversationId')!;
    try {
      await command(workspaceId, db, memberId, conversationId, action, through);
    } catch (error) {
      if (action === 'flag' && error instanceof Error && error.message === 'validation_failed')
        throw new Error('resolved');
      throw error;
    }
    onChange({ workspaceId, conversationId, memberId, action });
    return c.json({ ok: true } as const);
  }
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      switch (error.message) {
        case 'message_not_found':
          return jsonError(c, 404, API_ERROR_CODES.MESSAGE_NOT_FOUND, 'Message not found.');
        case 'not_found':
          return jsonError(
            c,
            404,
            API_ERROR_CODES.CONVERSATION_NOT_FOUND,
            'Conversation not found.'
          );
        case 'resolved':
        case 'validation_failed':
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Check the request.',
            error.message === 'resolved' ? { status: 'Reopen the conversation first.' } : undefined
          );
        default:
          throw error;
      }
    })
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .use('/conversations/:conversationId/*', async (c, next) => {
      if (!z.uuid().safeParse(c.req.param('conversationId')).success) throw new Error('not_found');
      return next();
    })
    .get('/counts', read, async (c) => {
      const { workspaceId, memberId } = c.get('workspace');
      return c.json(
        inboxCountsSchema.parse({
          ...(await countsForMember(workspaceId, db, memberId)),
          currentMemberId: memberId,
        })
      );
    })
    .get('/conversations', read, zValidator('query', filters, validate), async (c) => {
      const { workspaceId, memberId } = c.get('workspace');
      const query = c.req.valid('query');
      const range = await bounds(workspaceId, db, query.from, query.to);
      if (range.from && range.to && range.from >= range.to) throw new Error('validation_failed');
      const result = await list(workspaceId, db, memberId, { ...query, ...range });
      return c.json({
        items: result.items.map(summary),
        cursor: result.cursor,
        counts: inboxCountsSchema.parse({ ...result.counts, currentMemberId: memberId }),
      });
    })
    .get(thread, read, async (c) => {
      const { workspaceId, memberId } = c.get('workspace');
      const row = await detail(workspaceId, db, memberId, c.req.param('conversationId'));
      const window = replyWindow(row.conversation.lastIncomingAt, new Date());
      return c.json(
        inboxConversationDetailSchema.parse({
          ...summary(row),
          lastIncomingSeq: row.conversation.lastIncomingSeq.toString(),
          needsActionManual: row.conversation.needsActionManual,
          lastReadSeq: row.lastReadSeq?.toString() ?? null,
          forcedUnread: row.forcedUnread ?? false,
          window: { state: window.status, expiresAt: window.expiresAt?.toISOString() ?? null },
        })
      );
    })
    .get(`${thread}/timeline`, read, zValidator('query', history, validate), async (c) => {
      const { workspaceId, memberId } = c.get('workspace');
      const { cursor, limit } = c.req.valid('query');
      const result = await timeline(
        workspaceId,
        db,
        memberId,
        c.req.param('conversationId'),
        cursor?.s,
        limit
      );
      return c.json({
        items: result.items.map(timelineItem),
        cursor: result.cursor
          ? Buffer.from(JSON.stringify({ s: result.cursor })).toString('base64url')
          : null,
      });
    })
    .post(
      `${thread}/read`,
      reply,
      requireJsonBody,
      zValidator(
        'json',
        z.strictObject({
          source: z.enum(['open', 'arrival']),
          throughMessageId: z.uuid().optional(),
        }),
        validate
      ),
      (c) => {
        const input = c.req.valid('json');
        return run(c, input.source === 'open' ? 'read' : 'arrival', input.throughMessageId);
      }
    )
    .post(`${thread}/unread`, reply, (c) => run(c, 'unread'))
    .post(
      `${thread}/status`,
      reply,
      requireJsonBody,
      zValidator('json', z.strictObject({ status: z.enum(['open', 'resolved']) }), validate),
      (c) => run(c, c.req.valid('json').status === 'open' ? 'reopen' : 'resolve')
    )
    .put(
      `${thread}/needs-action`,
      reply,
      requireJsonBody,
      zValidator('json', z.strictObject({ value: z.boolean() }), validate),
      (c) => run(c, c.req.valid('json').value ? 'flag' : 'unflag')
    );
}
