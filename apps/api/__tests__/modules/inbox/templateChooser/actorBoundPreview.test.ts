import {
  permissionsForRole,
  templatePreviewResponseSchema,
  WorkspaceRole,
  type Permission,
} from '@repo/contracts';
import {
  inboxChannels,
  inboxConversations,
  sessions,
  whatsappTemplates,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';

import type { AuthSessionReader } from '../../../../src/modules/auth/types';
import {
  readActorBoundTemplatePreview,
  type TemplatePreviewActor,
} from '../../../../src/modules/inbox/templateChooser/actorBoundPreview';
import { createActorBoundTemplatePreviewRoutes } from '../../../../src/modules/inbox/templateChooser/actorBoundRoutes';
import { encodeTemplateCursor } from '../../../../src/modules/inbox/templateChooser/utils';

// All supported roles include inbox.read today. Keep the real matrix by default, and simulate
// its defensive removal once to make sure both middleware and snapshot authorization deny.
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual<typeof import('@repo/contracts')>('@repo/contracts');
  return { ...actual, permissionsForRole: jest.fn(actual.permissionsForRole) };
});
const actualPermissions =
  jest.requireActual<typeof import('@repo/contracts')>('@repo/contracts').permissionsForRole;
const permissions = actualPermissions(WorkspaceRole.AGENT);
beforeEach(() => jest.mocked(permissionsForRole).mockImplementation(actualPermissions));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const userId = uuid(2);
const memberId = uuid(3);
const sessionId = uuid(4);
const channelId = uuid(5);
const conversationId = uuid(6);
const token = 'synthetic-signed-session-token';
const timestamp = '2026-12-31T12:00:00.000Z';
const actor: TemplatePreviewActor = {
  workspaceId,
  userId,
  memberId,
  sessionId,
  sessionToken: token,
  permissions,
};
const request = {
  expectedUserId: userId,
  expectedMemberId: memberId,
  expectedSessionId: sessionId,
  expectedConversationId: conversationId,
  expectedPermissions: permissions,
};
const approved = {
  id: uuid(8),
  name: 'approved_preview',
  language: 'en',
  category: 'UTILITY',
  components: [
    { type: 'BODY', text: 'Literal 100% {{1}}' },
    {
      type: 'BUTTONS',
      buttons: [{ type: 'URL', text: 'Link', url: 'https://fixture.test/private-target' }],
    },
  ],
  updatedAt: new Date(timestamp),
};
const second = { ...approved, id: uuid(9), name: 'second_preview', language: 'fr' };
type Table =
  | typeof workspaces
  | typeof workspaceMembers
  | typeof sessions
  | typeof inboxConversations
  | typeof inboxChannels
  | typeof whatsappTemplates;
type Step = { table: Table; rows: readonly unknown[] };
function rows(
  overrides: Partial<
    Record<
      | 'workspace'
      | 'member'
      | 'session'
      | 'conversation'
      | 'channel'
      | 'templates'
      | 'languages'
      | 'sync'
      | 'finalSession',
      readonly unknown[]
    >
  > = {}
): Step[] {
  return [
    { table: workspaces, rows: overrides.workspace ?? [{ id: workspaceId }] },
    { table: workspaceMembers, rows: overrides.member ?? [{ role: WorkspaceRole.AGENT }] },
    { table: sessions, rows: overrides.session ?? [{ id: sessionId }] },
    { table: inboxConversations, rows: overrides.conversation ?? [{ id: conversationId }] },
    {
      table: inboxChannels,
      rows: overrides.channel ?? [{ id: channelId, type: 'whatsapp', status: 'connected' }],
    },
    { table: whatsappTemplates, rows: overrides.templates ?? [approved, second] },
    {
      table: whatsappTemplates,
      rows: overrides.languages ?? [{ language: 'en' }, { language: 'fr' }],
    },
    { table: whatsappTemplates, rows: overrides.sync ?? [{ at: timestamp }] },
    { table: sessions, rows: overrides.finalSession ?? [{ id: sessionId }] },
  ];
}

/** A scripted transaction, not a database emulator: real Drizzle predicates are recorded and
 * asserted; the dedicated real-PG acceptance suite independently tests actual SQL and contention. */
function database(steps: Step[] = rows()) {
  const queries: {
    table?: Table;
    condition?: SQL;
    lock?: string;
    limit?: number;
    distinct: boolean;
  }[] = [];
  function select(distinct = false) {
    const expected = steps[queries.length];
    if (!expected) throw new Error('Unexpected database read');
    const query: (typeof queries)[number] = { distinct };
    queries.push(query);
    const chain = {
      from(table: Table) {
        expect(table).toBe(expected.table);
        query.table = table;
        return chain;
      },
      where(condition: SQL) {
        query.condition = condition;
        return chain;
      },
      for(lock: string) {
        query.lock = lock;
        return chain;
      },
      orderBy() {
        return chain;
      },
      limit(limit: number) {
        query.limit = limit;
        return chain;
      },
      then(resolve: (value: readonly unknown[]) => unknown, reject: (reason: unknown) => unknown) {
        return Promise.resolve(expected.rows).then(resolve, reject);
      },
    };
    return chain;
  }
  const tx = { select: jest.fn(() => select()), selectDistinct: jest.fn(() => select(true)) };
  const transaction = jest.fn(async (run: (transaction: typeof tx) => unknown) => run(tx));
  return { db: { transaction } as unknown as Database, transaction, queries, tx };
}
function makeRoute({
  fixture = database(),
  authenticated = true,
  membership = true,
  verified = {
    user: { id: userId, name: 'Fixture', role: 'user', emailVerified: true },
    session: { id: sessionId, userId, token },
  } as unknown,
} = {}) {
  const getSessionUser = jest.fn(async () =>
    authenticated ? { id: userId, name: 'Fixture', role: 'user' } : null
  );
  const findMembership = jest.fn(async () =>
    membership ? { memberId, role: WorkspaceRole.AGENT } : null
  );
  // The real reader's declared type is narrower than the deliberately malformed fixture values.
  // Cross this test-only seam explicitly while retaining the actual reader's argument signature.
  const getSession = jest.fn<ReturnType<AuthSessionReader>, Parameters<AuthSessionReader>>(
    async () => verified as Awaited<ReturnType<AuthSessionReader>>
  );
  const routes = createActorBoundTemplatePreviewRoutes({
    db: fixture.db,
    getSessionUser,
    findMembership,
    getSession,
  });
  const app = new Hono()
    .onError(() => new Response('Generic unavailable', { status: 500 }))
    .route('/', routes);
  const path = `/api/workspaces/${workspaceId}/inbox/channels/${channelId}/templates/preview`;
  const send = (
    patch: Record<string, unknown> = {},
    {
      url = path,
      contentType = 'application/json',
      raw,
    }: { url?: string; contentType?: string; raw?: string } = {}
  ) =>
    app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, Cookie: 'session=synthetic-fixture' },
      body: raw ?? JSON.stringify({ ...request, ...patch }),
    });
  return { ...fixture, send, path, app, getSession, getSessionUser, findMembership };
}
async function refusal(response: Response, status: number, code?: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.text();
  if (code) expect(JSON.parse(body).error.code).toBe(code);
  expect(body).not.toContain(token);
  expect(body).not.toContain('approved_preview');
  expect(body).not.toContain('private-target');
}
const dialect = new PgDialect();
function predicate(query: { condition?: SQL }) {
  if (!query.condition) throw new Error('Expected scoped SQL predicate');
  return dialect.sqlToQuery(query.condition);
}

describe('actor-bound template preview staged route', () => {
  it('uses the actual strict body route, one snapshot, exact actor locks and bounded read-only projection', async () => {
    const f = makeRoute();
    const cursor = encodeTemplateCursor({ n: 'before', l: 'en' });
    const response = await f.send({
      q: '100%_\\',
      name: approved.name,
      language: 'en',
      limit: '1',
      cursor,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const parsed = templatePreviewResponseSchema.parse(await response.json());
    expect(parsed).toMatchObject({
      workspaceId,
      userId,
      memberId,
      sessionId,
      conversationId,
      permissions,
      channel: { id: channelId, type: 'whatsapp', status: 'connected' },
      items: [
        {
          id: approved.id,
          name: approved.name,
          bodyText: 'Literal 100% {{1}}',
          buttons: [{ type: 'URL', text: 'Link' }],
        },
      ],
      cursor: encodeTemplateCursor({ n: approved.name, l: 'en' }),
      languages: ['en', 'fr'],
      lastSyncedAt: timestamp,
    });
    expect(JSON.stringify(parsed)).not.toMatch(
      /synthetic-signed-session-token|private-target|second_preview/
    );
    expect(f.getSessionUser).toHaveBeenCalledWith(expect.any(Headers));
    expect(f.findMembership).toHaveBeenCalledWith(workspaceId, userId);
    expect(f.getSession).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      query: { disableCookieCache: true, disableRefresh: true },
    });
    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
    });
    expect(f.queries.map(({ table }) => table)).toEqual(rows().map(({ table }) => table));
    expect(f.queries.slice(0, 4).map(({ lock }) => lock)).toEqual([
      'share',
      'share',
      'share',
      'share',
    ]);
    expect(predicate(f.queries[0]!).params).toEqual([workspaceId, 'active']);
    const member = predicate(f.queries[1]!);
    expect(member.params).toEqual([workspaceId, memberId, userId]);
    expect(member.sql).toMatch(/removed_at.*is null/i);
    const session = predicate(f.queries[2]!);
    expect(session.params).toEqual([sessionId, userId, token]);
    expect(session.sql).toContain('clock_timestamp()');
    expect(predicate(f.queries[3]!).params).toEqual([workspaceId, conversationId, channelId]);
    const filter = predicate(f.queries[5]!);
    expect(filter.params).toEqual([
      workspaceId,
      channelId,
      'APPROVED',
      approved.name,
      'en',
      '%100\\%\\_\\\\%',
      '%100\\%\\_\\\\%',
      'before',
      'en',
    ]);
    expect(f.queries[5]?.limit).toBe(2);
    expect(f.queries[6]?.distinct).toBe(true);
    expect(predicate(f.queries[8]!)).toEqual(session);
  });

  it('uses the default limit, permits no invented filter, and returns a valid empty page', async () => {
    const f = makeRoute({ fixture: database(rows({ templates: [], languages: [], sync: [] })) });
    const response = await f.send();
    expect(response.status).toBe(200);
    expect(templatePreviewResponseSchema.parse(await response.json())).toMatchObject({
      items: [],
      cursor: null,
      languages: [],
      lastSyncedAt: null,
    });
    expect(f.queries[5]?.limit).toBe(51);
    expect(predicate(f.queries[5]!).params).toEqual([workspaceId, channelId, 'APPROVED']);
  });

  it('rejects malformed requests and private query-string searches before live-session or database reads', async () => {
    const f = makeRoute();
    await refusal(await f.send({}, { url: f.path + '?q=private' }), 422, 'validation_failed');
    await refusal(await f.send({}, { contentType: 'text/plain' }), 400, 'malformed_request');
    await refusal(await f.send({}, { raw: '{' }), 400, 'malformed_request');
    await refusal(await f.send({ extra: 'unsupported' }), 422, 'validation_failed');
    await refusal(await f.send({ expectedPermissions: ['orders.read'] }), 422, 'validation_failed');
    await refusal(await f.send({ limit: '101' }), 422, 'validation_failed');
    await refusal(await f.send({ cursor: 'invalid' }), 422, 'validation_failed');
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects absent authentication, membership and inbox permission before private reads', async () => {
    for (const [fixture, status, code] of [
      [makeRoute({ authenticated: false }), 401, 'unauthorized'],
      [makeRoute({ membership: false }), 404, 'workspace_not_found'],
    ] as const) {
      await refusal(await fixture.send(), status, code);
      expect(fixture.transaction).not.toHaveBeenCalled();
      expect(fixture.getSession).not.toHaveBeenCalled();
    }
    jest.mocked(permissionsForRole).mockReturnValue([]);
    const f = makeRoute();
    await refusal(await f.send(), 403, 'forbidden');
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects forged actor ids, permission mismatch and invalid channel before resolving the signed session', async () => {
    const f = makeRoute();
    await refusal(await f.send({ expectedUserId: uuid(90) }), 401, 'unauthorized');
    await refusal(await f.send({ expectedMemberId: uuid(90) }), 404, 'workspace_not_found');
    await refusal(await f.send({ expectedPermissions: ['inbox.read'] }), 403, 'forbidden');
    await refusal(
      await f.send({}, { url: f.path.replace(channelId, 'bad') }),
      404,
      'workspace_not_found'
    );
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { user: { id: userId } },
    { user: { id: uuid(91) }, session: { id: sessionId, userId, token } },
    { user: { id: userId }, session: { id: sessionId, userId: uuid(91), token } },
    { user: { id: userId }, session: { id: uuid(91), userId, token } },
    { user: { id: userId }, session: { id: sessionId, userId, token: '' } },
  ])(
    'denies malformed or mismatched live signed session %# without database access',
    async (verified) => {
      const f = makeRoute({ verified });
      await refusal(await f.send(), 401, 'unauthorized');
      expect(f.getSession).toHaveBeenCalledTimes(1);
      expect(f.transaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    [{ workspace: [] }, 404, 1],
    [{ member: [] }, 404, 2],
    [{ member: [{ role: 'unknown' }] }, 403, 2],
    [{ member: [{ role: WorkspaceRole.OWNER }] }, 403, 2],
    [{ session: [] }, 401, 3],
    [{ conversation: [] }, 404, 4],
    [{ channel: [] }, 404, 5],
    [{ channel: [{ id: channelId, type: 'instagram', status: 'connected' }] }, 404, 5],
    [{ finalSession: [] }, 401, 9],
  ] as const)(
    'fails closed after exact transactional proof changes %#',
    async (change, status, count) => {
      const f = makeRoute({ fixture: database(rows(change)) });
      await refusal(
        await f.send(),
        status,
        status === 401
          ? 'unauthorized'
          : status === 403
            ? 'forbidden'
            : count === 5
              ? 'channel_not_found'
              : 'workspace_not_found'
      );
      expect(f.queries).toHaveLength(count);
    }
  );

  it('fails exact snapshot read if the current role loses inbox.read even with a previously valid actor', async () => {
    jest.mocked(permissionsForRole).mockReturnValue(['orders.read'] satisfies Permission[]);
    const f = database();
    await expect(
      readActorBoundTemplatePreview(f.db, actor, channelId, conversationId, { limit: 1 })
    ).rejects.toMatchObject({ status: 403 });
    expect(f.queries).toHaveLength(2);
  });
});
