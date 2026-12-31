import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { AGENT_PROVIDER_REFUSAL_SUMMARY } from '../../../src/modules/aiAgent/constants';
import { createTransportAgentProvider } from '../../../src/modules/aiAgent/providerTransport';
import { createAiAgentRoutes } from '../../../src/modules/aiAgent/routes';
import type {
  AgentCatalogResolver,
  AgentConversationAccess,
  AgentHistoryReader,
} from '../../../src/modules/aiAgent/types';
import type { SessionUser } from '../../../src/middleware/types';
import {
  createSyntheticTransport,
  never,
  proposalAnswer,
  type SyntheticTransport,
} from '../../utils/syntheticAgentTransport';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SIBLING_CONVERSATION_ID = '6e2d3c4b-5f60-4b7c-9d8e-0f1a2b3c4d5e';
const VARIANT_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e';
const OTHER_WORKSPACE_ID = '9a9a9a9a-4e5f-4a6b-8c7d-9e0f1a2b3c4f';
const NOW = new Date('2026-12-30T10:00:00.000Z');
const OTHER_USER: SessionUser = { id: 'user-2', name: 'Other Person', role: 'user' };

/** The path of the proposal endpoint for one conversation. */
const pathFor = (conversationId: string) =>
  `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/${conversationId}/proposals`;

/** The caller's live state, changed mid-request by tests to model lost access. */
type Live = {
  user: SessionUser | null;
  member: boolean;
  access: boolean;
};

/** Builds the real route over the real adapter and a synthetic transport; nothing here can reach a network. */
function setup(
  transport: SyntheticTransport,
  options: {
    configured?: boolean;
    access?: (conversationId: string) => boolean;
    rows?: unknown;
    timeoutMs?: number;
  } = {}
) {
  const live: Live = { user: TEST_USER, member: true, access: true };
  const readHistory = jest.fn(async ({ workspaceId, conversationId }: Record<string, string>) => [
    { workspaceId, conversationId, role: 'customer', text: `TEST-ONLY from ${conversationId}` },
  ]);
  const resolveVariants = jest.fn(
    async () =>
      options.rows ?? [
        {
          workspaceId: WORKSPACE_ID,
          variantId: VARIANT_ID,
          status: 'active',
          productName: 'TEST-ONLY Kurta',
          variantLabel: 'Blue / M',
          unitPriceMinor: 129900,
          currency: 'INR',
          availableQuantity: 4,
        },
      ]
  );
  const conversationAccess = jest.fn<
    ReturnType<AgentConversationAccess>,
    Parameters<AgentConversationAccess>
  >(async ({ conversationId }) => live.access && (options.access?.(conversationId) ?? true));
  const aiAgentRoutes = createAiAgentRoutes({
    getSessionUser: async () => live.user,
    findMembership: async (workspaceId) =>
      live.member && workspaceId === WORKSPACE_ID
        ? { memberId: MEMBER_ID, role: WorkspaceRole.AGENT }
        : null,
    conversationAccess,
    agent:
      options.configured === false
        ? null
        : {
            provider: createTransportAgentProvider(transport),
            history: { readHistory } as unknown as AgentHistoryReader,
            catalog: { resolveVariants } as unknown as AgentCatalogResolver,
            timeoutMs: options.timeoutMs,
          },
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
  return { app, live, readHistory, resolveVariants, conversationAccess };
}

/** Sends the one request the typed client sends: a bodyless POST. */
function post(app: ReturnType<typeof setup>['app'], conversationId = CONVERSATION_ID) {
  return app.request(pathFor(conversationId), { method: 'POST' });
}

describe('AI copilot route over a synthetic provider transport', () => {
  it('returns a draft-only reply built from the path thread alone, never from the request body', async () => {
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY reply' })
    );
    const { app, readHistory } = setup(transport);
    const response = await app.request(pathFor(CONVERSATION_ID), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: OTHER_WORKSPACE_ID,
        conversationId: SIBLING_CONVERSATION_ID,
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      proposal: {
        kind: 'suggest_reply',
        scope: { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
        text: 'TEST-ONLY reply',
      },
      draftOnly: true,
      generatedAt: NOW.toISOString(),
    });
    expect(readHistory).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    const serialized = transport.calls[0]!.snapshot;
    expect(serialized).toContain(`TEST-ONLY from ${CONVERSATION_ID}`);
    for (const forbidden of [
      WORKSPACE_ID,
      MEMBER_ID,
      TEST_USER.id,
      TEST_USER.name,
      OTHER_WORKSPACE_ID,
      SIBLING_CONVERSATION_ID,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(transport.calls).toHaveLength(1);
  });

  it('answers a concurrent request for another thread with that thread’s turns only', async () => {
    const transport = createSyntheticTransport((request) =>
      proposalAnswer({ kind: 'suggest_reply', text: request.turns[0]!.text })
    );
    const { app } = setup(transport);
    const [first, second] = await Promise.all([
      post(app, CONVERSATION_ID),
      post(app, SIBLING_CONVERSATION_ID),
    ]);
    const firstBody = (await first.json()) as { proposal: { scope: unknown; text: string } };
    const secondBody = (await second.json()) as { proposal: { scope: unknown; text: string } };
    expect(firstBody.proposal).toMatchObject({
      scope: { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
      text: `TEST-ONLY from ${CONVERSATION_ID}`,
    });
    expect(secondBody.proposal).toMatchObject({
      scope: { workspaceId: WORKSPACE_ID, conversationId: SIBLING_CONVERSATION_ID },
      text: `TEST-ONLY from ${SIBLING_CONVERSATION_ID}`,
    });
  });

  it('prices a draft from the catalog and marks it not executable, with the response still draft-only', async () => {
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 2 }] })
    );
    const { app } = setup(transport);
    const body = (await (await post(app)).json()) as {
      draftOnly: boolean;
      proposal: { kind: string; executable: boolean; lines: { unitPriceMinor: number }[] };
    };
    expect(body.draftOnly).toBe(true);
    expect(body.proposal).toMatchObject({ kind: 'draft_order', executable: false });
    expect(body.proposal.lines[0]!.unitPriceMinor).toBe(129900);
  });

  it('hands off instead of drafting when the catalog row belongs to another workspace', async () => {
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 1 }] })
    );
    const { app } = setup(transport, {
      rows: [
        {
          workspaceId: OTHER_WORKSPACE_ID,
          variantId: VARIANT_ID,
          status: 'active',
          productName: 'TEST-ONLY Foreign',
          variantLabel: null,
          unitPriceMinor: 1,
          currency: 'INR',
          availableQuantity: 9,
        },
      ],
    });
    const response = await post(app);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text).proposal).toMatchObject({
      kind: 'handoff',
      cause: 'catalog_unavailable',
    });
    expect(text).not.toContain('Foreign');
    expect(text).not.toContain('executable');
  });

  it('returns a refusal as a fixed handoff and reads no catalog', async () => {
    const transport = createSyntheticTransport(() => ({ outcome: 'refused' }));
    const { app, resolveVariants } = setup(transport);
    const response = await post(app);
    expect(response.status).toBe(200);
    expect((await response.json()).proposal).toEqual({
      kind: 'handoff',
      scope: { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID },
      reason: 'out_of_policy',
      summary: AGENT_PROVIDER_REFUSAL_SUMMARY,
      cause: 'provider',
    });
    expect(resolveVariants).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an executable flag',
      { kind: 'draft_order', lines: [{ variantId: VARIANT_ID, quantity: 1 }], executable: true },
    ],
    ['a send action', { kind: 'send_message', text: 'TEST-ONLY' }],
    ['an auto-send flag', { kind: 'suggest_reply', text: 'TEST-ONLY', send: true }],
  ])(
    'hands off for output carrying %s, so nothing reaches the seller as an action',
    async (_label, proposal) => {
      const transport = createSyntheticTransport(() => proposalAnswer(proposal));
      const { app } = setup(transport);
      const text = await (await post(app)).text();
      expect(JSON.parse(text).proposal).toMatchObject({
        kind: 'handoff',
        cause: 'malformed_output',
      });
      expect(text).not.toContain('executable');
    }
  );

  it('answers a timed-out transport with a fixed handoff after one attempt, never an error body', async () => {
    const transport = createSyntheticTransport(() => never());
    const { app } = setup(transport, { timeoutMs: 20 });
    const response = await post(app);
    expect(response.status).toBe(200);
    expect((await response.json()).proposal).toMatchObject({
      kind: 'handoff',
      cause: 'provider_timeout',
    });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.signal.aborted).toBe(true);
  });

  it('never echoes a transport failure', async () => {
    const transport = createSyntheticTransport(() => Promise.reject(new Error('TEST-ONLY-SECRET')));
    const { app } = setup(transport);
    const text = await (await post(app)).text();
    expect(text).not.toContain('TEST-ONLY-SECRET');
    expect(JSON.parse(text).proposal).toMatchObject({ cause: 'provider_error' });
  });
});

describe('AI copilot route: access, with the transport never called when it is refused', () => {
  it('answers 503 and reads and calls nothing while no provider is configured', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const { app, readHistory, conversationAccess } = setup(transport, { configured: false });
    const response = await post(app);
    expect(response.status).toBe(503);
    expect(readHistory).not.toHaveBeenCalled();
    expect(conversationAccess).not.toHaveBeenCalled();
    expect(transport.calls).toHaveLength(0);
  });

  it('answers 404 for a conversation outside the workspace without reading or calling the transport', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const { app, readHistory } = setup(transport, {
      access: (conversationId) => conversationId !== SIBLING_CONVERSATION_ID,
    });
    const response = await post(app, SIBLING_CONVERSATION_ID);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'conversation_not_found' } });
    expect(readHistory).not.toHaveBeenCalled();
    expect(transport.calls).toHaveLength(0);
  });

  it('answers 401 and calls nothing without a session', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const { app, live } = setup(transport);
    live.user = null;
    expect((await post(app)).status).toBe(401);
    expect(transport.calls).toHaveLength(0);
  });

  it.each([
    [
      'the session now belongs to a different actor',
      (live: Live) => {
        live.user = OTHER_USER;
      },
      401,
    ],
    [
      'the session was revoked',
      (live: Live) => {
        live.user = null;
      },
      401,
    ],
    [
      'the member was removed',
      (live: Live) => {
        live.member = false;
      },
      404,
    ],
    [
      'the conversation is no longer reachable',
      (live: Live) => {
        live.access = false;
      },
      404,
    ],
  ])(
    'drops the provider’s answer and returns no proposal when %s while it was answering',
    async (_label, change, status) => {
      const transport = createSyntheticTransport(async () => {
        change(live);
        return proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY must not be returned' });
      });
      const { app, live } = setup(transport);
      const response = await post(app);
      const text = await response.text();
      expect(response.status).toBe(status);
      expect(text).not.toContain('must not be returned');
      expect(text).not.toContain('proposal');
      expect(transport.calls).toHaveLength(1);
    }
  );

  it('reads no catalog for a draft when access was lost while the provider answered', async () => {
    const transport = createSyntheticTransport(async () => {
      live.user = OTHER_USER;
      return proposalAnswer({
        kind: 'draft_order',
        lines: [{ variantId: VARIANT_ID, quantity: 1 }],
      });
    });
    const { app, live, resolveVariants } = setup(transport);
    expect((await post(app)).status).toBe(401);
    expect(resolveVariants).not.toHaveBeenCalled();
  });

  it('keeps the transport out when access is lost between reading the history and calling it', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const { app, live, readHistory } = setup(transport);
    readHistory.mockImplementationOnce(async ({ workspaceId, conversationId }) => {
      live.member = false;
      return [{ workspaceId, conversationId, role: 'customer', text: 'TEST-ONLY hi' }];
    });
    expect((await post(app)).status).toBe(404);
    expect(transport.calls).toHaveLength(0);
  });
});
