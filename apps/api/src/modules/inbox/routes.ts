import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  actorBoundInboxSendRequestSchema,
  actorBoundInboxSendResponseSchema,
  actorBoundInboxRetryRequestSchema,
  actorBoundInboxRetryResponseSchema,
  INBOX_SEARCH_BODY_MAX_BYTES,
  InboxTab,
  cursorSchema,
  inboxConversationDetailSchema,
  inboxConversationListItemSchema,
  inboxConversationSearchRequestSchema,
  inboxCountsSchema,
  retryMessageInputSchema,
  sendMessageInputSchema,
  sendMessageResultSchema,
  timelineItemSchema,
} from '@repo/contracts';
import { workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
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
import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { InboxError } from './errors';
import { decodeCursor, encodeCursor } from './cursor';
import { createInboxChannelRosterRoutes } from './channelRoster/routes';
import { command } from './commands';
import { EXPECTED_MEMBER_HEADER } from './constants';
import { countsForMember, detail, list, timeline } from './queries';
import type { Command, Message, OutboundService, Send, SendActor } from './types';
import { replyWindow } from './utils';

type Dependencies = {
  db: Database;
  outbound: OutboundService;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  onChange?: (hint: {
    workspaceId: string;
    conversationId: string;
    memberId: string;
    action: Command;
  }) => void;
};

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
    .refine((token) => key.safeParse(decodeCursor(token)).success)
    .optional(),
});
const history = z.strictObject({
  ...page,
  cursor: cursorSchema
    .transform(decodeCursor)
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
  if ('event' in row)
    return timelineItemSchema.parse({
      kind: 'event',
      event: { ...row.event, occurredAt: row.event.occurredAt.toISOString() },
    });
  const { message, retryEligible } = row;
  return timelineItemSchema.parse({
    kind: 'message',
    message: {
      ...message,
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

// Describe a stored send without provider identifiers, request hashes or the stored payload.
// isPrivate is the strict discriminator between a note and a provider send on every answer, replays included.
function sendResult(message: Message, retryEligible: boolean) {
  return sendMessageResultSchema.parse({
    id: message.id,
    conversationId: message.conversationId,
    isPrivate: message.isPrivate,
    deliveryStatus: message.deliveryStatus,
    retryEligible: message.isPrivate ? false : retryEligible,
    partialDelivery: message.partialDelivery,
    sendAbandoned: message.sendAbandoned,
  });
}

// Translate the validated body into the transactional send input, bound to the authenticated session actor.
function sendInput(
  conversationId: string,
  actor: SendActor & { memberId: string },
  body: ReturnType<typeof sendMessageInputSchema.parse>
): Send {
  const common = { conversationId, ...actor, clientMessageId: body.clientMessageId };
  return 'template' in body
    ? {
        ...common,
        kind: 'template',
        content: '',
        name: body.template.name,
        language: body.template.language,
        params: body.template.params,
        isPrivate: false,
      }
    : { ...common, kind: 'text', content: body.text, isPrivate: body.isPrivate };
}

// Mount at / before the broader workspace router, after request ID and CORS.
export function createInboxRoutes({
  db,
  outbound,
  getSessionUser,
  findMembership,
  onChange = () => undefined,
}: Dependencies) {
  const read = requirePermission('inbox.read');
  const reply = requirePermission('inbox.reply');
  const thread = '/conversations/:conversationId';
  // The session user, member and claimed permissions go to every read, which revalidates them in its own snapshot.
  const readerOf = (c: Context<WorkspaceContext>) => ({
    memberId: c.get('workspace').memberId,
    actorUserId: c.get('user').id,
    permissions: c.get('workspace').permissions,
  });
  // A current client names the member it selected. When it does, a read that resolved to any other member (or a malformed id) is the
  // same not-found a non-member gets, before any data is read; a client that sends nothing keeps the existing behaviour.
  const expectedMember = createMiddleware<WorkspaceContext>(async (c, next) => {
    const expected = c.req.header(EXPECTED_MEMBER_HEADER);
    if (
      expected !== undefined &&
      (!z.uuid().safeParse(expected).success ||
        expected.toLowerCase() !== c.get('workspace').memberId.toLowerCase())
    )
      throw new Error('workspace_not_found');
    return next();
  });
  // The strict new path is independently recognizable by old servers; never fall back to the legacy writer.
  const assertActor = (
    c: Context<WorkspaceContext>,
    expected: { expectedUserId: string; expectedMemberId: string }
  ) => {
    if (
      // All supplied ids have passed the strict UUID request schema. PostgreSQL UUIDs
      // have a canonical lower-case spelling; case is not a different actor.
      c.get('user').id.toLowerCase() !== expected.expectedUserId.toLowerCase() ||
      c.get('workspace').memberId.toLowerCase() !== expected.expectedMemberId.toLowerCase()
    )
      throw new Error('workspace_not_found');
  };
  const privateOutbound = createMiddleware<WorkspaceContext>(async (c, next) => {
    c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    if (new URL(c.req.url).search)
      return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
    return next();
  });
  async function submitFor(
    c: Context<WorkspaceContext>,
    body: ReturnType<typeof sendMessageInputSchema.parse>
  ) {
    const { workspaceId, memberId, permissions } = c.get('workspace');
    // The canonical existing writer revalidates session user, member and claimed permissions under locks.
    return outbound.sendMessage(
      workspaceId,
      db,
      sendInput(
        c.req.param('conversationId')!,
        { memberId, actorUserId: c.get('user').id, permissions },
        body
      )
    );
  }
  async function retryFor(
    c: Context<WorkspaceContext>,
    body: ReturnType<typeof retryMessageInputSchema.parse>
  ) {
    const { workspaceId, memberId, permissions } = c.get('workspace');
    const messageId = c.req.param('messageId');
    if (!messageId || !z.uuid().safeParse(messageId).success) throw new Error('message_not_found');
    const { content, acknowledgeDuplicate } = body;
    return outbound.retryMessage(workspaceId, db, {
      conversationId: c.req.param('conversationId')!,
      messageId,
      memberId,
      actorUserId: c.get('user').id,
      permissions,
      acknowledgeDuplicate,
      content:
        content && 'template' in content
          ? { kind: 'template', ...content.template }
          : content
            ? { kind: 'text', content: content.text }
            : undefined,
    });
  }
  // Notify only after the transaction has committed.
  async function run(c: Context<WorkspaceContext>, action: Command, through?: string) {
    const { workspaceId, memberId, permissions } = c.get('workspace');
    const conversationId = c.req.param('conversationId')!;
    try {
      // Reads are revalidated against the real session user, the current role and the claimed permissions inside the transaction.
      await command(workspaceId, db, memberId, conversationId, action, through, {
        actorUserId: c.get('user').id,
        permissions,
      });
    } catch (error) {
      if (action === 'flag' && error instanceof Error && error.message === 'validation_failed')
        throw new Error('resolved');
      throw error;
    }
    // A failed realtime hint cannot undo a committed command.
    try {
      await onChange({ workspaceId, conversationId, memberId, action });
    } catch {
      console.warn('Inbox change notification failed');
    }
    return c.json({ ok: true } as const);
  }
  return (
    new Hono<WorkspaceContext>()
      .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
      .onError((error, c) => {
        switch (error.message) {
          case 'forbidden':
            return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
          case 'workspace_not_found':
            return jsonError(
              c,
              404,
              API_ERROR_CODES.WORKSPACE_NOT_FOUND,
              AUTH_MESSAGES.WORKSPACE_NOT_FOUND
            );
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
              error.message === 'resolved'
                ? { status: 'Reopen the conversation first.' }
                : error instanceof InboxError
                  ? error.fields
                  : undefined
            );
          case 'window_expired':
            return jsonError(
              c,
              409,
              API_ERROR_CODES.WINDOW_EXPIRED,
              'The reply window has closed.'
            );
          case 'channel_disconnected':
            return jsonError(
              c,
              409,
              API_ERROR_CODES.CHANNEL_DISCONNECTED,
              'Reconnect the channel to send.'
            );
          case 'idempotency_conflict':
            return jsonError(
              c,
              409,
              API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
              'This request does not match the original.'
            );
          case 'rate_limited':
            // The admission window lasts at most 60 seconds; avoid claiming an exact remaining TTL.
            c.header('Retry-After', '60');
            return jsonError(
              c,
              429,
              API_ERROR_CODES.RATE_LIMITED,
              'Sending limit reached. Try again later.'
            );
          case 'service_unavailable':
            return jsonError(
              c,
              503,
              API_ERROR_CODES.SERVICE_UNAVAILABLE,
              'Sending is not available right now.'
            );
          case 'retry_not_allowed':
            return jsonError(
              c,
              409,
              API_ERROR_CODES.RETRY_NOT_ALLOWED,
              'This send cannot be retried.'
            );
          case 'template_not_approved':
            return jsonError(
              c,
              422,
              API_ERROR_CODES.TEMPLATE_NOT_APPROVED,
              'The template is not approved.'
            );
          case 'template_params_invalid':
            return jsonError(
              c,
              422,
              API_ERROR_CODES.TEMPLATE_PARAMS_INVALID,
              'Check the template parameters.'
            );
          default:
            throw error;
        }
      })
      // The read-only channel roster guards itself (no-store, session, workspace member, inbox.read, then a fresh actor check in its
      // own snapshot), so it is mounted ahead of the shared middleware below and adds none of its own to a sibling route.
      .route('/', createInboxChannelRosterRoutes({ db, getSessionUser, findMembership }))
      // Private search: nothing cacheable, and the search text lives only in the body, so any query string is refused unread. This runs
      // before authentication so even a refusal carries no-store and no URL ever has a search term worth keeping.
      .use('/search', async (c, next) => {
        c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
        if ([...new URL(c.req.url).searchParams].length)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        return next();
      })
      .use(`${thread}/messages/actor-bound`, privateOutbound)
      .use(`${thread}/messages/:messageId/retry/actor-bound`, privateOutbound)
      .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
      .use('/conversations/:conversationId/*', async (c, next) => {
        if (!z.uuid().safeParse(c.req.param('conversationId')).success)
          throw new Error('not_found');
        return next();
      })
      .get('/counts', read, expectedMember, async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        return c.json(
          inboxCountsSchema.parse({
            ...(await countsForMember(workspaceId, db, readerOf(c))),
            currentMemberId: memberId,
          })
        );
      })
      .get(
        '/conversations',
        read,
        expectedMember,
        zValidator('query', filters, validate),
        async (c) => {
          const { workspaceId, memberId } = c.get('workspace');
          const query = c.req.valid('query');
          const range = await bounds(workspaceId, db, query.from, query.to);
          if (range.from && range.to && range.from >= range.to)
            throw new Error('validation_failed');
          const result = await list(workspaceId, db, readerOf(c), { ...query, ...range });
          return c.json({
            items: result.items.map(summary),
            cursor: result.cursor,
            counts: inboxCountsSchema.parse({ ...result.counts, currentMemberId: memberId }),
          });
        }
      )
      // Searches conversations with the term in a JSON body: the same tab, channel, date and cursor filters as the list, the same search
      // rules, and the same actor-bound snapshot read. The answer is the list page shape, with counts that ignore the search.
      .post(
        '/search',
        read,
        expectedMember,
        async (c, next) => {
          if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json'))
            return jsonError(
              c,
              400,
              API_ERROR_CODES.MALFORMED_REQUEST,
              AUTH_MESSAGES.MALFORMED_REQUEST
            );
          return next();
        },
        bodyLimit({
          maxSize: INBOX_SEARCH_BODY_MAX_BYTES,
          onError: (c) =>
            jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
        }),
        requireJsonBody,
        zValidator('json', inboxConversationSearchRequestSchema, validate),
        async (c) => {
          const { workspaceId, memberId } = c.get('workspace');
          const { cursor, ...request } = c.req.valid('json');
          // The cursor must be a key this route issued, exactly as on the list route.
          if (cursor && !key.safeParse(decodeCursor(cursor)).success)
            throw new Error('validation_failed');
          const range = await bounds(workspaceId, db, request.from, request.to);
          if (range.from && range.to && range.from >= range.to)
            throw new Error('validation_failed');
          const result = await list(workspaceId, db, readerOf(c), {
            ...request,
            from: range.from,
            to: range.to,
            cursor,
          });
          return c.json({
            items: result.items.map(summary),
            cursor: result.cursor,
            counts: inboxCountsSchema.parse({ ...result.counts, currentMemberId: memberId }),
          });
        }
      )
      .get(thread, read, expectedMember, async (c) => {
        const { workspaceId } = c.get('workspace');
        const row = await detail(workspaceId, db, readerOf(c), c.req.param('conversationId'));
        const window = replyWindow(row.conversation.lastIncomingAt, new Date());
        return c.json(
          inboxConversationDetailSchema.parse({
            ...summary(row),
            needsActionManual: row.conversation.needsActionManual,
            lastReadMessageId: row.lastReadMessageId,
            forcedUnread: row.forcedUnread ?? false,
            window: { state: window.status, expiresAt: window.expiresAt?.toISOString() ?? null },
          })
        );
      })
      .get(
        `${thread}/timeline`,
        read,
        expectedMember,
        zValidator('query', history, validate),
        async (c) => {
          const { workspaceId } = c.get('workspace');
          const { cursor, limit } = c.req.valid('query');
          const result = await timeline(
            workspaceId,
            db,
            readerOf(c),
            c.req.param('conversationId'),
            cursor?.s,
            limit,
            outbound.providerSends
          );
          return c.json({
            items: result.items.map(timelineItem),
            cursor: result.cursor ? encodeCursor({ s: result.cursor }) : null,
          });
        }
      )
      .post(
        `${thread}/read`,
        reply,
        expectedMember,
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
      .post(
        `${thread}/messages`,
        reply,
        requireJsonBody,
        zValidator('json', sendMessageInputSchema, validate),
        async (c) => {
          const result = await submitFor(c, c.req.valid('json'));
          // A replay returns 200; a new provider send is accepted for later dispatch.
          const status = result.replayed ? 200 : result.message.isPrivate ? 201 : 202;
          return c.json(sendResult(result.message, result.retryEligible), status);
        }
      )
      .post(
        `${thread}/messages/:messageId/retry`,
        reply,
        requireJsonBody,
        zValidator('json', retryMessageInputSchema, validate),
        async (c) => {
          const message = await retryFor(c, c.req.valid('json'));
          return c.json(sendResult(message, false), 202);
        }
      )
      .post(
        `${thread}/messages/actor-bound`,
        reply,
        requireJsonBody,
        zValidator('json', actorBoundInboxSendRequestSchema, validate),
        async (c) => {
          const body = c.req.valid('json');
          assertActor(c, body);
          const { workspaceId, memberId } = c.get('workspace');
          const result = await submitFor(c, body.input);
          const status = result.replayed ? 200 : result.message.isPrivate ? 201 : 202;
          return c.json(
            actorBoundInboxSendResponseSchema.parse({
              workspaceId,
              memberId,
              userId: c.get('user').id,
              clientMessageId: result.message.clientMessageId,
              result: sendResult(result.message, result.retryEligible),
            }),
            status
          );
        }
      )
      .post(
        `${thread}/messages/:messageId/retry/actor-bound`,
        reply,
        requireJsonBody,
        zValidator('json', actorBoundInboxRetryRequestSchema, validate),
        async (c) => {
          const body = c.req.valid('json');
          assertActor(c, body);
          const { workspaceId, memberId } = c.get('workspace');
          const message = await retryFor(c, body.input);
          return c.json(
            actorBoundInboxRetryResponseSchema.parse({
              workspaceId,
              memberId,
              userId: c.get('user').id,
              result: sendResult(message, false),
            }),
            202
          );
        }
      )
      .post(`${thread}/unread`, reply, expectedMember, (c) => run(c, 'unread'))
      .post(
        `${thread}/status`,
        reply,
        expectedMember,
        requireJsonBody,
        zValidator('json', z.strictObject({ status: z.enum(['open', 'resolved']) }), validate),
        (c) => run(c, c.req.valid('json').status === 'open' ? 'reopen' : 'resolve')
      )
      .put(
        `${thread}/needs-action`,
        reply,
        expectedMember,
        requireJsonBody,
        zValidator('json', z.strictObject({ value: z.boolean() }), validate),
        (c) => run(c, c.req.valid('json').value ? 'flag' : 'unflag')
      )
  );
}
