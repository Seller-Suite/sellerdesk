import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const sessionUserId = randomUUID();
// The two locks a mounted read takes first: the active workspace, then the member and its stored role.
const authorised = [[{ status: 'active' }], [{ role: 'agent' }]];
// A read's snapshot checks, in order: the active workspace, then the member with its role and join time.
const readerChecks = [[{ status: 'active' }], [{ role: 'agent', joinedAt: new Date(0) }]];
const base = '/api/workspaces/' + workspaceId + '/inbox';
const thread = base + '/conversations/' + randomUUID();
const { db, calls } = createFakeDatabase([]);
const app = new Hono().route(
  '/',
  createInboxRoutes({
    db,
    outbound: { providerSends: true, sendMessage: jest.fn(), retryMessage: jest.fn() },
    getSessionUser: async (headers) =>
      headers.has('anonymous') ? null : { id: 'user', name: 'Seller', role: 'user' },
    findMembership: async (id) =>
      id === workspaceId ? { memberId: randomUUID(), role: WorkspaceRole.AGENT } : null,
  })
);

describe('Inbox HTTP validation', () => {
  it('requires a session and hides inaccessible workspaces before parsing filters', async () => {
    expect((await app.request(base + '/counts', { headers: { anonymous: '1' } })).status).toBe(401);
    expect(
      (await app.request(base.replace(workspaceId, randomUUID()) + '/conversations?offset=1'))
        .status
    ).toBe(404);
    expect((await app.request(base + '/conversations/invalid')).status).toBe(404);
  });
  it.each([
    'tab=needsAction',
    'tab=open',
    'offset=1',
    'from=yesterday',
    'limit=0',
    'limit=101',
    'cursor=e30',
    'cursor=bad',
    'limit=1&limit=2',
  ])('rejects %s', async (query) => {
    expect((await app.request(base + '/conversations?' + query)).status).toBe(422);
  });
  it('rejects malformed sequence keys, JSON and unrecognized commands', async () => {
    expect((await app.request(thread + '/timeline?cursor=e30')).status).toBe(422);
    const post = { method: 'POST', headers: { 'content-type': 'application/json' } };
    expect((await app.request(thread + '/read', { ...post, body: '{' })).status).toBe(400);
    expect(
      (await app.request(thread + '/read', { ...post, body: '{"source":"other"}' })).status
    ).toBe(422);
    expect(
      (await app.request(thread + '/status', { ...post, body: '{"status":"pending"}' })).status
    ).toBe(422);
    expect(calls).toHaveLength(0);
  });
});

describe('Inbox command actor preconditions', () => {
  const memberId = randomUUID();
  it.each([
    ['/read', 'POST', { source: 'open' }],
    ['/read', 'POST', { source: 'arrival' }],
    ['/status', 'POST', { status: 'resolved' }],
    ['/status', 'POST', { status: 'open' }],
    ['/unread', 'POST', undefined],
    ['/needs-action', 'PUT', { value: true }],
    ['/needs-action', 'PUT', { value: false }],
  ] as const)(
    'refuses a rebound expected member before database work: %s %s',
    async (path, method, body) => {
      const fake = createFakeDatabase([]);
      const onChange = jest.fn();
      const router = createInboxRoutes({
        db: fake.db,
        outbound: { providerSends: false, sendMessage: jest.fn(), retryMessage: jest.fn() },
        getSessionUser: async () => ({ id: sessionUserId, name: 'Test', role: 'user' }),
        findMembership: async () => ({ memberId, role: WorkspaceRole.AGENT }),
        onChange,
      });
      for (const expected of [randomUUID(), 'not-a-uuid']) {
        const response = await router.request(thread + path, {
          method,
          headers: { 'content-type': 'application/json', 'X-Expected-Member-Id': expected },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(fake.calls).toHaveLength(0);
        expect(onChange).not.toHaveBeenCalled();
      }
    }
  );
});

describe('Inbox member routes', () => {
  const memberId = randomUUID();
  const actor = { joinedAt: new Date(0) };
  const now = new Date('2026-01-02T00:00:00Z');
  const conversation = {
    id: thread.split('/').pop()!,
    channelId: randomUUID(),
    status: 'open',
    needsAction: true,
    needsActionManual: false,
    needsActionReason: 'customer_waiting',
    sortAt: now,
    lastMessagePreview: 'Hello',
    lastMessageKind: 'text',
    lastMessageDirection: 'incoming',
    version: 1,
    lastIncomingSeq: 9n,
    lastIncomingAt: now,
    lastHumanReplySeq: 0n,
    needsActionClearedThroughSeq: 0n,
    searchText: 'internal',
  };
  const row = {
    conversation,
    channelType: 'whatsapp',
    contact: { id: randomUUID(), displayName: 'Test', phone: null, handle: null },
    customer: null,
    unreadCount: 1,
    forcedUnread: true,
    lastReadMessageId: randomUUID(),
  };
  const counts = { all: 101, resolved: 1, unread: 3, needsAction: 5 };

  // Exercise middleware, routes and domain operations with queued SQL responses.
  function setup(results: unknown[]) {
    const fake = createFakeDatabase(results);
    const onChange = jest.fn();
    const router = createInboxRoutes({
      db: fake.db,
      outbound: { providerSends: true, sendMessage: jest.fn(), retryMessage: jest.fn() },
      onChange,
      getSessionUser: async () => ({ id: sessionUserId, name: 'Test', role: 'user' }),
      findMembership: async (id) =>
        id === workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
    });
    const request = (path: string, body?: unknown) =>
      router.request(
        path,
        body === undefined
          ? {}
          : {
              method: path.endsWith('needs-action') ? 'PUT' : 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
      );
    return { request, onChange, calls: fake.calls };
  }

  it('pages filtered summaries without exposing search material or member read markers', async () => {
    const { request } = setup([
      [{ start: now, end: null }],
      ...readerChecks,
      [counts],
      [row, row],
      ...readerChecks,
      [counts],
      [],
    ]);
    const path =
      base + '/conversations?tab=needs_action&limit=1&q=Hello&channelId=' + conversation.channelId;
    const first = await (await request(path + '&from=2026-01-02')).json();
    expect(first.counts).toEqual({ ...counts, currentMemberId: memberId });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({
      id: conversation.id,
      sortAt: now.toISOString(),
      unreadCount: 1,
    });
    expect(first.items[0]).not.toHaveProperty('searchText');
    expect(first.items[0]).not.toHaveProperty('lastReadMessageId');
    expect(first.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await (await request(path + '&cursor=' + first.cursor)).json()).toEqual({
      items: [],
      cursor: null,
      counts: first.counts,
    });
  });
  it('rejects reversed instants and hides a missing workspace during date conversion', async () => {
    const { request } = setup([[]]);
    expect(
      (await request(base + '/conversations?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z'))
        .status
    ).toBe(422);
    expect((await request(base + '/conversations?to=2026-01-01')).status).toBe(404);
  });
  it('maps only public read markers and the effective window, including no incoming message', async () => {
    const { request } = setup([
      ...readerChecks,
      [row],
      ...readerChecks,
      [
        {
          ...row,
          forcedUnread: null,
          lastReadMessageId: null,
          conversation: { ...conversation, lastIncomingAt: null },
        },
      ],
      ...readerChecks,
      [],
    ]);
    const detail = await (await request(thread)).json();
    expect(detail).toMatchObject({
      forcedUnread: true,
      lastReadMessageId: row.lastReadMessageId,
      window: { expiresAt: '2026-01-02T23:55:00.000Z' },
    });
    expect(detail).not.toHaveProperty('lastIncomingSeq');
    expect(await (await request(thread)).json()).toMatchObject({
      forcedUnread: false,
      lastReadMessageId: null,
      window: { state: 'expired', expiresAt: null },
    });
    expect((await request(thread)).status).toBe(404);
  });
  it('merges activity and messages, redacts deleted content and resumes with an opaque key', async () => {
    const message = {
      id: randomUUID(),
      conversationId: conversation.id,
      version: 1,
      clientMessageId: null,
      origin: 'seller',
      direction: 'outgoing',
      kind: 'text',
      content: 'redacted',
      contentTruncated: false,
      isPrivate: false,
      isDeleted: true,
      senderMemberId: memberId,
      providerCreatedAt: now,
      deliveryStatus: 'failed',
      providerErrorCode: 'failed',
      providerMessageId: 'private',
      partialDelivery: false,
      sendAbandoned: false,
      seq: 9007199254740994n,
    };
    const event = {
      id: randomUUID(),
      eventType: 'resolved',
      subjectType: 'conversation',
      subjectId: conversation.id,
      actorMemberId: memberId,
      occurredAt: now,
      sourceKey: 'private',
      seq: message.seq + 1n,
    };
    const older = {
      ...message,
      id: randomUUID(),
      seq: message.seq - 1n,
      content: 'old',
      isDeleted: false,
      providerErrorCode: null,
    };
    const { request } = setup([
      ...readerChecks,
      [conversation],
      [
        { message, retryEligible: false },
        { message: older, retryEligible: true },
      ],
      [event],
      ...readerChecks,
      [conversation],
      [{ message: older, retryEligible: true }],
      [],
    ]);
    const path = thread + '/timeline?limit=2';
    const page = await (await request(path)).json();
    expect(page.items).toMatchObject([
      { kind: 'event', event: { id: event.id, occurredAt: now.toISOString() } },
      {
        kind: 'message',
        message: { id: message.id, content: '', deliveryError: { code: 'failed' } },
      },
    ]);
    expect(JSON.stringify(page)).not.toMatch(/private|redacted|"seq"/);
    expect(page.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await (await request(path + '&cursor=' + page.cursor)).json()).toMatchObject({
      cursor: null,
      items: [
        { message: { id: older.id, content: 'old', deliveryError: null, retryEligible: true } },
      ],
    });
  });
  it.each([
    ['status', { status: 'resolved' }, 'resolve'],
    ['status', { status: 'open' }, 'reopen'],
    ['needs-action', { value: true }, 'flag'],
    ['needs-action', { value: false }, 'unflag'],
    ['read', { source: 'arrival' }, 'arrival'],
    ['read', { source: 'open' }, 'read'],
    ['unread', {}, 'unread'],
  ] as const)(
    'dispatches %s %j to the current member and emits %s after commit',
    async (path, body, action) => {
      const { request, onChange } = setup([
        ...authorised,
        [actor],
        [{ ...conversation }],
        [{ connectedAt: now }],
        [],
        [],
      ]);
      expect(await (await request(thread + '/' + path, body)).json()).toEqual({ ok: true });
      expect(onChange).toHaveBeenCalledWith({
        workspaceId,
        conversationId: conversation.id,
        memberId,
        action,
      });
    }
  );
  it('never writes or emits for foreign messages, inaccessible conversations or resolved flags', async () => {
    const { request, onChange, calls } = setup([
      ...authorised,
      [actor],
      [conversation],
      [],
      ...authorised,
      [actor],
      [],
      ...authorised,
      [actor],
      [{ ...conversation, status: 'resolved' }],
    ]);
    const foreign = await request(thread + '/read', {
      source: 'open',
      throughMessageId: randomUUID(),
    });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toMatchObject({ error: { code: 'message_not_found' } });
    expect((await request(thread + '/status', { status: 'open' })).status).toBe(404);
    const resolved = await request(thread + '/needs-action', { value: true });
    expect(resolved.status).toBe(422);
    expect(await resolved.json()).toMatchObject({
      error: { code: 'validation_failed', fields: { status: expect.any(String) } },
    });
    expect(calls.some((call) => ['insert', 'update'].includes(call.method))).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
  it('preserves the committed read target if realtime is unavailable', async () => {
    const { request, onChange, calls } = setup([
      ...authorised,
      [actor],
      [conversation],
      [{ seq: 7n }],
      [],
    ]);
    onChange.mockRejectedValueOnce(new Error('offline'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(
        (await request(thread + '/read', { source: 'open', throughMessageId: randomUUID() })).status
      ).toBe(200);
      expect(calls.find((call) => call.method === 'values')?.args[0]).toMatchObject({
        lastReadSeq: 7n,
        memberId,
        workspaceId,
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
