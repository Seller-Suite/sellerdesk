import { WorkspaceRole, type Permission } from '@repo/contracts';
import { Hono } from 'hono';

import { createApiClient } from '../../../../../packages/api-client/src/client';
import { requestAiProposal } from '../../../../../packages/api-client/src/aiCopilot';
import { createApp } from '../../../src/app';
import { createAiAgentRoutes } from '../../../src/modules/aiAgent/routes';
import type {
  AgentCatalogResolver,
  AgentConversationAccess,
  AgentHistoryReader,
  AgentProposalDependencies,
  TextAgentProvider,
} from '../../../src/modules/aiAgent/types';
import type { SessionUser } from '../../../src/middleware/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

let mockRolePermissions: Permission[] | null = null;
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return {
    ...actual,
    permissionsForRole: (role: never) => mockRolePermissions ?? actual.permissionsForRole(role),
  };
});

/** The permissions the test member's role really grants. */
function actualPermissions(): Permission[] {
  return jest.requireActual('@repo/contracts').permissionsForRole(WorkspaceRole.AGENT);
}

const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const VARIANT_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e';
const OTHER_WORKSPACE_ID = '9a9a9a9a-4e5f-4a6b-8c7d-9e0f1a2b3c4f';
const PATH = `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/${CONVERSATION_ID}/proposals`;
const NOW = new Date('2026-12-30T10:00:00.000Z');

/** One synthetic customer message in the authorized conversation. */
const HISTORY = [
  {
    workspaceId: WORKSPACE_ID,
    conversationId: CONVERSATION_ID,
    role: 'customer' as const,
    text: 'TEST-ONLY: Do you have the blue kurta in medium?',
  },
];

const CATALOG_ROW = {
  workspaceId: WORKSPACE_ID,
  variantId: VARIANT_ID,
  status: 'active' as const,
  productName: 'TEST-ONLY Kurta',
  variantLabel: 'Blue / M',
  unitPriceMinor: 129900,
  currency: 'INR',
  availableQuantity: 4,
};

/** The caller's live state, read fresh by the route on every check; tests change it mid-request. */
type Live = {
  user: SessionUser | null;
  member: boolean;
  memberId: string;
  role: WorkspaceRole;
  access: boolean;
};

type Setup = {
  signedIn?: boolean;
  member?: boolean;
  configured?: boolean;
  access?: boolean;
  history?: unknown;
  proposal?: unknown;
  providerError?: Error;
  catalogRows?: unknown;
  /** Runs once the history has been read, before the provider is invoked. */
  afterHistory?: (live: Live) => void;
  /** Runs inside the provider call, while the request is slow. */
  duringProvider?: (live: Live) => void;
  /** Runs when the catalog is read, after the provider returned. */
  duringCatalog?: (live: Live) => void;
};

/** Builds the real route in the composed app with deterministic synthetic ports and no model. */
function setup(options: Setup = {}) {
  const {
    signedIn = true,
    member = true,
    configured = true,
    access = true,
    history = HISTORY,
    proposal = { kind: 'suggest_reply', text: 'TEST-ONLY: Yes, it is in stock.' },
    catalogRows = [CATALOG_ROW],
  } = options;
  const live: Live = {
    user: signedIn ? TEST_USER : null,
    member,
    memberId: MEMBER_ID,
    role: WorkspaceRole.AGENT,
    access,
  };
  const order: string[] = [];
  const propose = jest.fn<ReturnType<TextAgentProvider['propose']>, never[]>(async () => {
    order.push('provider');
    options.duringProvider?.(live);
    if (options.providerError) throw options.providerError;
    return proposal;
  });
  const readHistory = jest.fn<ReturnType<AgentHistoryReader['readHistory']>, never[]>(async () => {
    order.push('history');
    options.afterHistory?.(live);
    return history;
  });
  const resolveVariants = jest.fn<ReturnType<AgentCatalogResolver['resolveVariants']>, never[]>(
    async () => {
      order.push('catalog');
      options.duringCatalog?.(live);
      return catalogRows;
    }
  );
  const conversationAccess = jest.fn<
    ReturnType<AgentConversationAccess>,
    Parameters<AgentConversationAccess>
  >(async () => live.access);
  const getSessionUser = jest.fn<Promise<SessionUser | null>, [Headers]>(async () => live.user);
  const agent: AgentProposalDependencies = {
    provider: { propose } as TextAgentProvider,
    history: { readHistory } as AgentHistoryReader,
    catalog: { resolveVariants } as AgentCatalogResolver,
  };
  const aiAgentRoutes = createAiAgentRoutes({
    getSessionUser,
    findMembership: async (workspaceId) =>
      live.member && workspaceId === WORKSPACE_ID
        ? { memberId: live.memberId, role: live.role }
        : null,
    conversationAccess,
    agent: configured ? agent : null,
    now: () => NOW,
  });
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    aiAgentRoutes,
  });
  return {
    app,
    propose,
    readHistory,
    resolveVariants,
    conversationAccess,
    getSessionUser,
    live,
    order,
  };
}

/** Sends the one request the typed client sends: a bodyless POST. */
function post(app: ReturnType<typeof setup>['app'], url = PATH) {
  return app.request(url, { method: 'POST' });
}

describe('POST .../ai-copilot/conversations/:conversationId/proposals', () => {
  beforeEach(() => {
    mockRolePermissions = null;
  });

  it('returns a draft-only reply for an authorized member, marked private and not cached', async () => {
    const { app, propose, readHistory } = setup();
    const response = await post(app);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      proposal: {
        kind: 'suggest_reply',
        scope: { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
        text: 'TEST-ONLY: Yes, it is in stock.',
      },
      draftOnly: true,
      generatedAt: NOW.toISOString(),
    });
    expect(readHistory).toHaveBeenCalledTimes(1);
    expect(propose).toHaveBeenCalledTimes(1);
  });

  it('binds the provider and history to the path workspace and conversation, never to the request body', async () => {
    const { app, readHistory } = setup();
    const response = await app.request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: OTHER_WORKSPACE_ID, conversationId: 'x' }),
    });
    expect(response.status).toBe(200);
    expect(readHistory.mock.calls[0]).toEqual([
      { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
      expect.objectContaining({ signal: expect.anything() }),
    ]);
  });

  it('prices a draft order from the current catalog, not from the model, and marks it not executable', async () => {
    const { app } = setup({
      proposal: { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 2 }] },
    });
    const body = await (await post(app)).json();
    expect(body.proposal).toMatchObject({
      kind: 'draft_order',
      executable: false,
      lines: [
        {
          variantId: VARIANT_ID,
          quantity: 2,
          productName: 'TEST-ONLY Kurta',
          unitPriceMinor: 129900,
          currency: 'INR',
          availableQuantity: 4,
        },
      ],
    });
    expect(body.draftOnly).toBe(true);
  });

  it('turns a draft the catalog cannot cover into a handoff instead of a draft', async () => {
    const { app } = setup({
      proposal: { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 9 }] },
    });
    const body = await (await post(app)).json();
    expect(body.proposal).toMatchObject({
      kind: 'handoff',
      cause: 'item_unavailable',
      reason: 'unavailable_data',
    });
  });

  it('refuses catalog rows from another workspace by handing off', async () => {
    const { app } = setup({
      proposal: { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 1 }] },
      catalogRows: [{ ...CATALOG_ROW, workspaceId: OTHER_WORKSPACE_ID }],
    });
    const body = await (await post(app)).json();
    expect(body.proposal).toMatchObject({ kind: 'handoff', cause: 'catalog_unavailable' });
  });

  it('returns a fixed handoff when the provider fails and never echoes its error text', async () => {
    const { app } = setup({
      providerError: new Error('TEST-ONLY secret provider failure customer@example.test'),
    });
    const response = await post(app);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain('secret provider failure');
    expect(text).not.toContain('customer@example.test');
    expect(JSON.parse(text).proposal).toMatchObject({ kind: 'handoff', cause: 'provider_error' });
  });

  it('hands off when the provider returns output outside the strict schema', async () => {
    const { app } = setup({
      proposal: {
        kind: 'suggest_reply',
        text: 'ok',
        sendNow: true,
        workspaceId: OTHER_WORKSPACE_ID,
      },
    });
    const body = await (await post(app)).json();
    expect(body.proposal).toMatchObject({ kind: 'handoff', cause: 'malformed_output' });
  });

  it('answers 422 without calling the provider when the conversation has nothing readable', async () => {
    const { app, propose } = setup({ history: [] });
    const response = await post(app);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    expect(propose).not.toHaveBeenCalled();
  });

  it('answers 422 when the history reader returns another conversation or workspace', async () => {
    const { app, propose } = setup({
      history: [{ ...HISTORY[0], workspaceId: OTHER_WORKSPACE_ID }],
    });
    expect((await post(app)).status).toBe(422);
    expect(propose).not.toHaveBeenCalled();
  });

  describe('denials', () => {
    it('answers 401 without a session and reads nothing', async () => {
      const { app, readHistory, conversationAccess } = setup({ signedIn: false });
      expect((await post(app)).status).toBe(401);
      expect(readHistory).not.toHaveBeenCalled();
      expect(conversationAccess).not.toHaveBeenCalled();
    });

    it('answers 404 for a non-member of the workspace and reads nothing', async () => {
      const { app, readHistory } = setup({ member: false });
      const response = await post(app);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'workspace_not_found' } });
      expect(readHistory).not.toHaveBeenCalled();
    });

    it.each(['inbox.read', 'inbox.reply', 'products.read'] as const)(
      'answers 403 and reads nothing when %s is missing',
      async (missing) => {
        mockRolePermissions = (
          ['inbox.read', 'inbox.reply', 'products.read'] as Permission[]
        ).filter((permission) => permission !== missing);
        const { app, readHistory, propose, conversationAccess } = setup();
        const response = await post(app);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } });
        expect(conversationAccess).not.toHaveBeenCalled();
        expect(readHistory).not.toHaveBeenCalled();
        expect(propose).not.toHaveBeenCalled();
      }
    );

    it('answers 404 for a conversation outside the workspace and never calls the provider', async () => {
      const { app, propose, readHistory } = setup({ access: false });
      const response = await post(app);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'conversation_not_found' } });
      expect(readHistory).not.toHaveBeenCalled();
      expect(propose).not.toHaveBeenCalled();
    });

    it('answers 404 for a malformed conversation id', async () => {
      const { app, conversationAccess } = setup();
      const response = await post(
        app,
        `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/not-a-uuid/proposals`
      );
      expect(response.status).toBe(404);
      expect(conversationAccess).not.toHaveBeenCalled();
    });

    it('answers 503 without reading anything while no provider is configured', async () => {
      const { app, readHistory, conversationAccess } = setup({ configured: false });
      const response = await post(app);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'service_unavailable' } });
      expect(readHistory).not.toHaveBeenCalled();
      expect(conversationAccess).not.toHaveBeenCalled();
    });
  });

  describe('fresh authorization before and after the provider', () => {
    const OTHER_USER: SessionUser = { id: 'user-2', name: 'Someone Else', role: 'user' };
    const OTHER_MEMBER_ID = '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5e';

    /** Asserts the refusal, that no draft content leaked, and which phase it stopped at. */
    async function expectRefused(response: Response, status: number, code: string) {
      expect(response.status).toBe(status);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ error: { code } });
      expect(text).not.toContain('TEST-ONLY');
    }

    describe.each([
      ['after the history is read, before the provider', 'afterHistory'],
      ['while the provider runs', 'duringProvider'],
    ] as const)('%s', (_name, phase) => {
      const refuseBeforeProvider = phase === 'afterHistory';

      it('refuses with 401 when the session was revoked, and keeps the provider out when still before it', async () => {
        const { app, propose, live } = setup({ [phase]: (state: Live) => (state.user = null) });
        await expectRefused(await post(app), 401, 'unauthorized');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
        expect(live.user).toBeNull();
      });

      it('refuses with 401 when the session now belongs to a different actor', async () => {
        const { app, propose } = setup({ [phase]: (state: Live) => (state.user = OTHER_USER) });
        await expectRefused(await post(app), 401, 'unauthorized');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
      });

      it('refuses with 404 when the member was removed', async () => {
        const { app, propose } = setup({ [phase]: (state: Live) => (state.member = false) });
        await expectRefused(await post(app), 404, 'workspace_not_found');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
      });

      it('refuses with 404 when the membership is now a different member', async () => {
        const { app, propose } = setup({
          [phase]: (state: Live) => (state.memberId = OTHER_MEMBER_ID),
        });
        await expectRefused(await post(app), 404, 'workspace_not_found');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
      });

      it('refuses with 403 when a required permission was removed', async () => {
        const { app, propose } = setup({
          [phase]: () => {
            mockRolePermissions = ['inbox.read'];
          },
        });
        await expectRefused(await post(app), 403, 'forbidden');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
      });

      it('refuses with 403 when the permissions changed at all, even to a superset', async () => {
        const { app } = setup({
          [phase]: () => {
            mockRolePermissions = [...actualPermissions(), 'orders.priceOverride'] as Permission[];
          },
        });
        await expectRefused(await post(app), 403, 'forbidden');
      });

      it('refuses with 404 when the conversation is no longer reachable', async () => {
        const { app, propose } = setup({ [phase]: (state: Live) => (state.access = false) });
        await expectRefused(await post(app), 404, 'conversation_not_found');
        expect(propose).toHaveBeenCalledTimes(refuseBeforeProvider ? 0 : 1);
      });
    });

    it('revalidates after the provider and before the catalog is read for a draft order', async () => {
      const { app, resolveVariants } = setup({
        proposal: { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 1 }] },
        duringProvider: (state) => (state.user = null),
      });
      await expectRefused(await post(app), 401, 'unauthorized');
      expect(resolveVariants).not.toHaveBeenCalled();
    });

    it('revalidates once more at the very end, after the catalog read', async () => {
      const { app, resolveVariants } = setup({
        proposal: { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 1 }] },
        duringCatalog: (state) => (state.user = OTHER_USER),
      });
      await expectRefused(await post(app), 401, 'unauthorized');
      expect(resolveVariants).toHaveBeenCalledTimes(1);
    });

    it('reads the session from the request headers each time, not the identity captured at the start', async () => {
      const { app, getSessionUser } = setup();
      const response = await app.request(PATH, {
        method: 'POST',
        headers: { cookie: 'session=TEST-ONLY' },
      });
      expect(response.status).toBe(200);
      // requireAuth, before the provider, after the provider and at the end.
      expect(getSessionUser).toHaveBeenCalledTimes(4);
      for (const [headers] of getSessionUser.mock.calls) {
        expect(headers.get('cookie')).toBe('session=TEST-ONLY');
      }
    });

    it('runs history, then the check, then the provider, in that order', async () => {
      const seen: string[] = [];
      const { app, order, getSessionUser } = setup();
      getSessionUser.mockImplementation(async () => {
        seen.push(`check@${order.length}`);
        return TEST_USER;
      });
      expect((await post(app)).status).toBe(200);
      expect(order).toEqual(['history', 'provider']);
      // After requireAuth (0 steps), the check after history (1), after the provider (2), and the last (2).
      expect(seen).toEqual(['check@0', 'check@1', 'check@2', 'check@2']);
    });

    it('still serves a caller whose state never changed', async () => {
      const { app } = setup();
      expect((await post(app)).status).toBe(200);
    });
  });

  it('exposes no send, order, stock or payment endpoint', async () => {
    const { app } = setup();
    for (const suffix of ['send', 'orders', 'stock', 'payments']) {
      const response = await app.request(`${PATH.replace('/proposals', '')}/${suffix}`, {
        method: 'POST',
      });
      expect(response.status).toBe(404);
    }
  });

  it('answers 405/404 for reads on the proposal endpoint, which only drafts on POST', async () => {
    const { app, propose } = setup();
    const response = await app.request(PATH, { method: 'GET' });
    expect([404, 405]).toContain(response.status);
    expect(propose).not.toHaveBeenCalled();
  });
});

describe('POST .../proposals/actor-bound', () => {
  const OTHER_MEMBER = '99999999-1111-4111-8111-111111111111';
  function postBound(app: ReturnType<typeof setup>['app'], body: unknown) {
    return app.request(PATH + '/actor-bound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  beforeEach(() => {
    mockRolePermissions = null;
  });

  it('attests to the same current member and returns only a draft', async () => {
    const { app, order } = setup();
    const response = await postBound(app, { expectedMemberId: MEMBER_ID });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      memberId: MEMBER_ID,
      draftOnly: true,
      proposal: {
        kind: 'suggest_reply',
        scope: { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
      },
    });
    expect(order).toEqual(['history', 'provider']);
  });

  it('refuses a retired member proof before reading the conversation or invoking any port', async () => {
    const { app, conversationAccess, order } = setup();
    const response = await postBound(app, { expectedMemberId: OTHER_MEMBER });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(conversationAccess).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it.each([
    {},
    { expectedMemberId: 'invalid' },
    { expectedMemberId: MEMBER_ID, workspaceId: OTHER_WORKSPACE_ID },
  ])('rejects malformed actor requests without invoking any port: %j', async (body) => {
    const { app, order } = setup();
    expect((await postBound(app, body)).status).toBe(422);
    expect(order).toEqual([]);
  });

  it('rechecks the member immediately before history reads', async () => {
    const { app, order, live, conversationAccess } = setup();
    conversationAccess.mockImplementationOnce(async () => {
      live.memberId = OTHER_MEMBER;
      return true;
    });
    expect((await postBound(app, { expectedMemberId: MEMBER_ID })).status).toBe(404);
    expect(order).toEqual([]);
  });

  it('cannot return a response after a membership replacement inside the provider', async () => {
    const { app, order } = setup({
      duringProvider: (live) => {
        live.memberId = OTHER_MEMBER;
      },
    });
    expect((await postBound(app, { expectedMemberId: MEMBER_ID })).status).toBe(404);
    expect(order).toEqual(['history', 'provider']);
  });

  it('remains disabled when no provider has been configured', async () => {
    const { app, order } = setup({ configured: false });
    expect((await postBound(app, { expectedMemberId: MEMBER_ID })).status).toBe(503);
    expect(order).toEqual([]);
  });
});

describe('strict mounted actor proof, backward-compatible with member-only clients', () => {
  const userId = 'e0000000-1111-4111-8111-111111111111';
  const replacementUserId = 'e0000000-2222-4222-8222-222222222222';
  const scope = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };

  it('attests actual user and member through the real typed SDK and mounted Hono app, no legacy fallback', async () => {
    const { app, order, live, conversationAccess } = setup();
    live.user = { ...TEST_USER, id: userId };
    const base = 'https://synthetic-ai.invalid';
    const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      async (input, init) => {
        const req = new Request(input, init);
        expect(new URL(req.url).origin).toBe(base);
        expect(new URL(req.url).pathname).toBe(PATH + '/actor-bound');
        expect(await req.clone().json()).toEqual({
          expectedMemberId: MEMBER_ID,
          expectedUserId: userId,
        });
        const response = await app.fetch(req);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        return response;
      }
    );
    const client = createApiClient(base, {
      fetch: transport,
      auth: { usesBrowserCookies: true },
    });
    const strict = { expectedMemberId: MEMBER_ID, expectedUserId: userId, isCurrent: () => true };
    const result = await requestAiProposal(client, scope, strict);
    expect(result).toMatchObject({
      draftOnly: true,
      proposal: { kind: 'suggest_reply', scope },
    });
    expect(order).toEqual(['history', 'provider']);
    const priorReads = conversationAccess.mock.calls.length;
    // A new authenticated account could resolve the same membership id. The expected
    // user is not a source of authority, it must match the real request session.
    live.user = { ...TEST_USER, id: replacementUserId };
    await expect(requestAiProposal(client, scope, strict)).rejects.toMatchObject({
      status: 404,
      code: 'workspace_not_found',
    });
    expect(conversationAccess).toHaveBeenCalledTimes(priorReads);
    expect(order).toEqual(['history', 'provider']);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('keeps legacy response shape and agent-null strict path fail-closed before any reads', async () => {
    const configured = setup();
    configured.live.user = { ...TEST_USER, id: userId };
    const legacy = await configured.app.request(PATH + '/actor-bound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMemberId: MEMBER_ID }),
    });
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).not.toHaveProperty('userId');
    const disabled = setup({ configured: false });
    disabled.live.user = { ...TEST_USER, id: userId };
    const response = await disabled.app.request(PATH + '/actor-bound', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMemberId: MEMBER_ID, expectedUserId: userId }),
    });
    expect(response.status).toBe(503);
    expect(disabled.conversationAccess).not.toHaveBeenCalled();
    expect(disabled.order).toEqual([]);
  });
});
