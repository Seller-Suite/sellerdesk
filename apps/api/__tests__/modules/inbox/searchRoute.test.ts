import { randomUUID } from 'node:crypto';
import { INBOX_SEARCH_BODY_MAX_BYTES, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const memberId = randomUUID();
const searchPath = '/api/workspaces/' + workspaceId + '/inbox/search';
// A read's snapshot checks, in order: the active workspace, then the member with its role and join time.
const readerChecks = [[{ status: 'active' }], [{ role: 'agent', joinedAt: new Date(0) }]];
const now = new Date('2026-01-02T00:00:00Z');
const counts = { all: 7, resolved: 1, unread: 3, needsAction: 5 };

const conversation = {
  id: randomUUID(),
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
  searchText: 'internal search material',
};
const row = {
  conversation,
  channelType: 'whatsapp',
  contact: { id: randomUUID(), displayName: 'Test', phone: null, handle: null },
  customer: null,
  unreadCount: 1,
  forcedUnread: false,
  lastReadMessageId: null,
};

// Mounts the real routes over a queue of SQL answers; an anonymous header makes the session lookup fail.
function setup(results: unknown[] = []) {
  const fake = createFakeDatabase(results);
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db: fake.db,
      outbound: { providerSends: true, sendMessage: jest.fn(), retryMessage: jest.fn() },
      getSessionUser: async (headers) =>
        headers.has('anonymous') ? null : { id: randomUUID(), name: 'Seller', role: 'user' },
      findMembership: async (id) =>
        id === workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
    })
  );
  // Posts a JSON body exactly as the typed client does.
  const post = (body: unknown, init: RequestInit = {}, path = searchPath) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(init.headers as object) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { app, post, calls: fake.calls };
}

describe('POST /inbox/search guards, in order, before anything is read', () => {
  it('marks every answer private and uncacheable, including a refusal before authentication', async () => {
    const { post, calls } = setup();
    const anonymous = await post({ q: 'asha' }, { headers: { anonymous: '1' } });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('cache-control')).toBe('private, no-store');
    const withQuery = await post({ q: 'asha' }, {}, searchPath + '?q=asha');
    expect(withQuery.status).toBe(422);
    expect(withQuery.headers.get('cache-control')).toBe('private, no-store');
    const bad = await post({ q: 'ab' });
    expect(bad.status).toBe(422);
    expect(bad.headers.get('cache-control')).toBe('private, no-store');
    expect(calls).toHaveLength(0);
  });

  it.each(['?q=asha', '?limit=1', '?cursor=x', '?anything'])(
    'refuses any query string (%s) unread, even for an unauthenticated caller',
    async (query) => {
      const { post, calls } = setup();
      expect((await post({ q: 'asha' }, {}, searchPath + query)).status).toBe(422);
      expect(
        (await post({ q: 'asha' }, { headers: { anonymous: '1' } }, searchPath + query)).status
      ).toBe(422);
      expect(calls).toHaveLength(0);
    }
  );

  it('hides an inaccessible workspace before the body is read', async () => {
    const { post, calls } = setup();
    const other = '/api/workspaces/' + randomUUID() + '/inbox/search';
    expect((await post({ q: 'asha' }, {}, other)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('answers a body that is not JSON content, not parseable, or too large without reading it', async () => {
    const { app, post, calls } = setup();
    const plain = await app.request(searchPath, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ q: 'asha' }),
    });
    expect(plain.status).toBe(400);
    expect((await post('{')).status).toBe(400);
    const large = await post({ q: 'asha', cursor: 'a'.repeat(INBOX_SEARCH_BODY_MAX_BYTES) });
    expect(large.status).toBe(413);
    expect((await large.json()).error.code).toBe('payload_too_large');
    expect(large.headers.get('cache-control')).toBe('private, no-store');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['no term', {}],
    ['a term of two characters', { q: 'ab' }],
    ['a term of 101 characters', { q: 'a'.repeat(101) }],
    ['a term with NUL', { q: 'ab\0c' }],
    ['a term that is not a string', { q: 123 }],
    ['an unknown key', { q: 'asha', offset: 1 }],
    ['an assignee filter', { q: 'asha', assigneeId: randomUUID() }],
    ['a label filter', { q: 'asha', label: 'vip' }],
    ['a priority filter', { q: 'asha', priority: 'high' }],
    ['a limit of zero', { q: 'asha', limit: 0 }],
    ['a limit of 101', { q: 'asha', limit: 101 }],
    ['a fractional limit', { q: 'asha', limit: 1.5 }],
    ['a string limit', { q: 'asha', limit: '5' }],
    ['a made-up tab', { q: 'asha', tab: 'open' }],
    ['a cursor that is not ours', { q: 'asha', cursor: 'e30' }],
    ['a cursor that is not a token', { q: 'asha', cursor: 'not a token!' }],
    ['a date that is not real', { q: 'asha', from: '2026-02-30' }],
    ['an instant instead of a date', { q: 'asha', from: '2026-01-01T00:00:00Z' }],
    ['dates in the wrong order', { q: 'asha', from: '2026-02-02', to: '2026-02-01' }],
    ['a channel that is not a UUID', { q: 'asha', channelId: 'x' }],
  ])('refuses %s with a validation error and reads nothing', async (_label, body) => {
    const { post, calls } = setup();
    const response = await post(body);
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('validation_failed');
    expect(calls).toHaveLength(0);
  });
});

describe('POST /inbox/search reads', () => {
  it('pages with the same actor-bound snapshot, never echoes the term, and keeps counts unfiltered', async () => {
    const { post, calls } = setup([...readerChecks, [counts], [row, row]]);
    const response = await post({ q: 'Asha 919876543210', limit: 1, tab: 'needs_action' });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.counts).toEqual({ ...counts, currentMemberId: memberId });
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).not.toHaveProperty('searchText');
    expect(body.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(body)).not.toMatch(/919876543210|internal search material/);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('answers a term that normalises below three characters with a validation error', async () => {
    // Two digits after the separators are stripped: too short once normalised, though three characters long as typed.
    const { post } = setup([...readerChecks, [counts]]);
    const response = await post({ q: '+9 1' });
    expect(response.status).toBe(422);
  });

  it('uses the issued cursor and plain dates through the workspace time zone', async () => {
    const issued = setup([...readerChecks, [counts], [row, row]]);
    const first = await (await issued.post({ q: 'asha', limit: 1 })).json();
    const next = setup([[{ start: now, end: null }], ...readerChecks, [counts], []]);
    const response = await next.post({
      q: 'asha',
      limit: 1,
      cursor: first.cursor,
      from: '2026-01-02',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [], cursor: null });
  });

  it('refuses a member that is no longer bound, with the same 404 as the list', async () => {
    const { post } = setup([[{ status: 'active' }], []]);
    const response = await post({ q: 'asha' });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('workspace_not_found');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
});
