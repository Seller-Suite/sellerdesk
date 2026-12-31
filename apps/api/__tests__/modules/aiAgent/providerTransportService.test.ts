import {
  AGENT_HANDOFF_SUMMARIES,
  AGENT_PROVIDER_REFUSAL_SUMMARY,
} from '../../../src/modules/aiAgent/constants';
import { AgentAccessLostError, AgentContextError } from '../../../src/modules/aiAgent/errors';
import { createTransportAgentProvider } from '../../../src/modules/aiAgent/providerTransport';
import { proposeAgentAction } from '../../../src/modules/aiAgent/proposeAction';
import type {
  AgentCatalogResolver,
  AgentHistoryReader,
  AgentProposalDependencies,
} from '../../../src/modules/aiAgent/types';
import {
  createSyntheticTransport,
  never,
  proposalAnswer,
  type SyntheticTransport,
} from '../../utils/syntheticAgentTransport';

const scope = {
  workspaceId: 'a0000000-0000-4000-8000-000000000001',
  conversationId: 'a0000000-0000-4000-8000-000000000002',
};
const otherScope = {
  workspaceId: 'a0000000-0000-4000-8000-000000000003',
  conversationId: 'a0000000-0000-4000-8000-000000000004',
};
const variantId = 'a0000000-0000-4000-8000-00000000000a';
const SECRET = 'TEST-ONLY-WIRE-SECRET-do-not-leak';

/** A catalog row as the resolver reports it, with overrides. */
function row(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: scope.workspaceId,
    variantId,
    status: 'active',
    productName: 'TEST-ONLY Kurta',
    variantLabel: 'M / Blue',
    unitPriceMinor: 129900,
    currency: 'INR',
    availableQuantity: 5,
    ...overrides,
  };
}

/** A draft order proposal for one line. */
const draft = (quantity = 1, extra: Record<string, unknown> = {}) => ({
  kind: 'draft_order',
  lines: [{ variantId, quantity }],
  ...extra,
});

/** Builds the service with the real adapter over a synthetic transport and read-only fake ports. */
function build(
  transport: SyntheticTransport,
  options: { rows?: unknown; timeoutMs?: number; scopeOverride?: typeof scope } = {}
) {
  const active = options.scopeOverride ?? scope;
  const readHistory = jest.fn(async (requested: typeof scope) => [
    { ...requested, role: 'customer', text: `TEST-ONLY hello from ${requested.conversationId}` },
  ]);
  const resolveVariants = jest.fn(async () => options.rows ?? [row()]);
  const deps: AgentProposalDependencies = {
    provider: createTransportAgentProvider(transport),
    history: { readHistory } as unknown as AgentHistoryReader,
    catalog: { resolveVariants } as unknown as AgentCatalogResolver,
    timeoutMs: options.timeoutMs,
  };
  return { deps, readHistory, resolveVariants, active };
}

describe('provider transport through the service: scope and prompt', () => {
  it('sends the provider only the authorized thread’s turns, with no scope, actor or catalog', async () => {
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY reply' })
    );
    const { deps, readHistory } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toEqual({ kind: 'suggest_reply', scope, text: 'TEST-ONLY reply' });
    expect(readHistory).toHaveBeenCalledWith(scope, expect.anything());
    expect(transport.calls).toHaveLength(1);
    const serialized = transport.calls[0]!.snapshot;
    expect(serialized).toContain(`TEST-ONLY hello from ${scope.conversationId}`);
    expect(serialized).not.toContain(scope.workspaceId);
    expect(serialized).not.toContain(otherScope.conversationId);
    expect(Object.keys(transport.calls[0]!.request).sort()).toEqual(['instructions', 'turns']);
  });

  it('never reaches the transport when the history belongs to another workspace or thread', async () => {
    for (const foreign of [
      { ...scope, workspaceId: otherScope.workspaceId },
      { ...scope, conversationId: otherScope.conversationId },
    ]) {
      const transport = createSyntheticTransport(() => proposalAnswer({}));
      const { deps } = build(transport);
      (deps.history.readHistory as jest.Mock).mockResolvedValueOnce([
        { ...scope, role: 'customer', text: 'TEST-ONLY mine' },
        { ...foreign, role: 'customer', text: 'TEST-ONLY foreign' },
      ]);
      await expect(proposeAgentAction(deps, scope)).rejects.toBeInstanceOf(AgentContextError);
      expect(transport.calls).toHaveLength(0);
    }
  });

  it('keeps two concurrent threads apart: each answer is bound to its own scope and turns', async () => {
    const transport = createSyntheticTransport(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, request.turns[0]!.text.length % 7));
      return proposalAnswer({ kind: 'suggest_reply', text: request.turns[0]!.text });
    });
    const { deps } = build(transport);
    const [first, second] = await Promise.all([
      proposeAgentAction(deps, scope),
      proposeAgentAction(deps, otherScope),
    ]);
    expect(first).toEqual({
      kind: 'suggest_reply',
      scope,
      text: `TEST-ONLY hello from ${scope.conversationId}`,
    });
    expect(second).toEqual({
      kind: 'suggest_reply',
      scope: otherScope,
      text: `TEST-ONLY hello from ${otherScope.conversationId}`,
    });
  });
});

describe('provider transport through the service: drafts stay data', () => {
  it('prices a draft from the catalog, marks it not executable and sends nothing', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer(draft(2)));
    const { deps, resolveVariants } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toEqual({
      kind: 'draft_order',
      scope,
      executable: false,
      lines: [
        {
          variantId,
          quantity: 2,
          productName: 'TEST-ONLY Kurta',
          variantLabel: 'M / Blue',
          unitPriceMinor: 129900,
          currency: 'INR',
          availableQuantity: 5,
        },
      ],
    });
    expect(resolveVariants).toHaveBeenCalledTimes(1);
    expect(transport.calls).toHaveLength(1);
  });

  it.each([
    ['an executable flag', draft(1, { executable: true })],
    ['a model price on the draft', draft(1, { unitPriceMinor: 1 })],
    [
      'a model price on a line',
      { kind: 'draft_order', lines: [{ variantId, quantity: 1, unitPriceMinor: 1 }] },
    ],
    ['a customer or destination', draft(1, { customerId: 'cust-1', phone: '+910000000000' })],
    ['a confirmed order state', draft(1, { status: 'confirmed', paymentStatus: 'paid' })],
    ['another workspace', draft(1, { workspaceId: otherScope.workspaceId })],
    [
      'another conversation',
      { kind: 'suggest_reply', text: 'x', conversationId: otherScope.conversationId },
    ],
    ['an auto-send flag', { kind: 'suggest_reply', text: 'x', send: true }],
    ['a send action', { kind: 'send_message', text: 'x' }],
    ['an order creation action', { kind: 'create_order', lines: [{ variantId, quantity: 1 }] }],
    ['a payment action', { kind: 'record_payment', amountMinor: 100 }],
    ['a stock action', { kind: 'adjust_stock', variantId, delta: -1 }],
    [
      'a duplicate variant',
      {
        kind: 'draft_order',
        lines: [
          { variantId, quantity: 1 },
          { variantId: variantId.toUpperCase(), quantity: 1 },
        ],
      },
    ],
    ['a quantity of zero', draft(0)],
    ['a fractional quantity', draft(1.5)],
  ])('hands off, reading no catalog and returning no draft, for %s', async (_label, proposal) => {
    const transport = createSyntheticTransport(() => proposalAnswer(proposal));
    const { deps, resolveVariants } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({
      kind: 'handoff',
      scope,
      cause: 'malformed_output',
      summary: AGENT_HANDOFF_SUMMARIES.malformed_output,
    });
    expect(JSON.stringify(result)).not.toContain('executable');
    expect(resolveVariants).not.toHaveBeenCalled();
    expect(transport.calls).toHaveLength(1);
  });

  it('marks a valid draft not executable, since the model has no way to say otherwise', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer(draft(1)));
    const { deps } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'draft_order', executable: false });
  });

  it('hands off when the catalog cannot cover the draft', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer(draft(9)));
    const { deps } = build(transport, { rows: [row({ availableQuantity: 2 })] });
    await expect(proposeAgentAction(deps, scope)).resolves.toMatchObject({
      kind: 'handoff',
      cause: 'item_unavailable',
    });
  });

  it('hands off when the catalog answers for another workspace', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer(draft(1)));
    const { deps } = build(transport, { rows: [row({ workspaceId: otherScope.workspaceId })] });
    await expect(proposeAgentAction(deps, scope)).resolves.toMatchObject({
      kind: 'handoff',
      cause: 'catalog_unavailable',
    });
  });
});

describe('provider transport through the service: refusal and failure', () => {
  it('turns a provider refusal into a fixed handoff and reads no catalog', async () => {
    const transport = createSyntheticTransport(() => ({ outcome: 'refused' }));
    const { deps, resolveVariants } = build(transport);
    await expect(proposeAgentAction(deps, scope)).resolves.toEqual({
      kind: 'handoff',
      scope,
      reason: 'out_of_policy',
      summary: AGENT_PROVIDER_REFUSAL_SUMMARY,
      cause: 'provider',
    });
    expect(resolveVariants).not.toHaveBeenCalled();
  });

  it('never relays refusal text the provider adds', async () => {
    const transport = createSyntheticTransport(() => ({ outcome: 'refused', text: SECRET }));
    const { deps } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'malformed_output' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('hands off with a fixed summary when the transport fails, and never echoes its error', async () => {
    const transport = createSyntheticTransport(() => Promise.reject(new Error(SECRET)));
    const { deps } = build(transport);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({
      kind: 'handoff',
      cause: 'provider_error',
      summary: AGENT_HANDOFF_SUMMARIES.provider_error,
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(transport.calls).toHaveLength(1);
  });
});

describe('provider transport through the service: timeout and retry uncertainty', () => {
  it('times out a transport that never answers, aborts its signal, and tries only once', async () => {
    const transport = createSyntheticTransport(() => never());
    const { deps } = build(transport, { timeoutMs: 20 });
    const started = Date.now();
    const result = await proposeAgentAction(deps, scope);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'provider_timeout' });
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.signal.aborted).toBe(true);
  });

  it('drops a late valid answer after a timeout, and a new request starts clean with its own answer', async () => {
    let releaseFirst: (value: unknown) => void = () => undefined;
    const transport = createSyntheticTransport((_request, _options, callNumber) =>
      callNumber === 1
        ? new Promise((resolve) => (releaseFirst = resolve))
        : proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY second request' })
    );
    const { deps } = build(transport, { timeoutMs: 20 });
    const first = await proposeAgentAction(deps, scope);
    expect(first).toMatchObject({ kind: 'handoff', cause: 'provider_timeout' });

    releaseFirst(proposalAnswer({ kind: 'suggest_reply', text: 'TEST-ONLY stale first answer' }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(transport.calls).toHaveLength(1);

    const second = await proposeAgentAction(deps, scope);
    expect(second).toEqual({ kind: 'suggest_reply', scope, text: 'TEST-ONLY second request' });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.signal.aborted).toBe(false);
    expect(transport.calls[1]!.signal).not.toBe(transport.calls[0]!.signal);
    expect(JSON.stringify(second)).not.toContain('stale');
  });

  it('through the service: an abort between provider return and dispatch never sends and yields no draft', async () => {
    const transport = createSyntheticTransport(() =>
      proposalAnswer({ kind: 'draft_order', lines: [{ variantId, quantity: 1 }] })
    );
    const { deps, resolveVariants } = build(transport);
    const controller = new AbortController();
    const pending = deps.provider.propose(
      { scope, history: [{ ...scope, role: 'customer', text: 'TEST-ONLY hi' }] },
      { signal: controller.signal }
    );
    controller.abort();
    await expect(pending).rejects.toThrow('agent_provider_cancelled');
    expect(transport.calls).toHaveLength(0);
    expect(resolveVariants).not.toHaveBeenCalled();
  });

  it('does not retry after an ambiguous failure, even though the provider may have processed the request', async () => {
    const transport = createSyntheticTransport(() => Promise.reject(new Error('ECONNRESET')));
    const { deps } = build(transport);
    await proposeAgentAction(deps, scope);
    await proposeAgentAction(deps, scope);
    // One attempt per seller request: the second call is the seller asking again, not an automatic retry.
    expect(transport.calls).toHaveLength(2);
  });
});

describe('provider transport through the service: access lost around the provider', () => {
  it('keeps the transport out when the check after the history fails', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer({}));
    const { deps } = build(transport);
    await expect(
      proposeAgentAction(
        {
          ...deps,
          revalidate: async () => {
            throw new AgentAccessLostError('forbidden');
          },
        },
        scope
      )
    ).rejects.toBeInstanceOf(AgentAccessLostError);
    expect(transport.calls).toHaveLength(0);
  });

  it('drops the provider’s answer and reads no catalog when access is lost while it was answering', async () => {
    const transport = createSyntheticTransport(() => proposalAnswer(draft(1)));
    const { deps, resolveVariants } = build(transport);
    let checks = 0;
    await expect(
      proposeAgentAction(
        {
          ...deps,
          revalidate: async () => {
            checks += 1;
            if (checks === 2) throw new AgentAccessLostError('unauthorized');
          },
        },
        scope
      )
    ).rejects.toBeInstanceOf(AgentAccessLostError);
    expect(transport.calls).toHaveLength(1);
    expect(resolveVariants).not.toHaveBeenCalled();
  });
});
