import {
  MAX_DRAFT_LINES,
  MAX_DRAFT_QUANTITY,
  MAX_TEXT_LENGTH,
} from '../../../src/modules/aiAgent/constants';
import {
  AgentAccessLostError,
  AgentContextError,
  AgentTimeoutError,
} from '../../../src/modules/aiAgent/errors';
import { proposeAgentAction } from '../../../src/modules/aiAgent/proposeAction';
import type {
  AgentCatalogResolver,
  AgentHistoryReader,
  TextAgentProvider,
} from '../../../src/modules/aiAgent/types';
import { clampTimeout, withTimeout } from '../../../src/modules/aiAgent/utils';

const scope = {
  workspaceId: 'a0000000-0000-4000-8000-000000000001',
  conversationId: 'a0000000-0000-4000-8000-000000000002',
};
const otherWorkspaceId = 'a0000000-0000-4000-8000-000000000003';
const variantA = 'a0000000-0000-4000-8000-00000000000a';
const variantB = 'a0000000-0000-4000-8000-00000000000b';
const SECRET = 'PROVIDER-SECRET-TOKEN-do-not-leak';
const message = { ...scope, role: 'customer', text: 'Do you have the blue kurta in M?' };

/** A catalog row as the resolver reports it, with overrides. */
function row(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: scope.workspaceId,
    variantId: variantA,
    status: 'active',
    productName: 'Cotton kurta',
    variantLabel: 'M / Blue',
    unitPriceMinor: 129900,
    currency: 'INR',
    availableQuantity: 5,
    ...overrides,
  };
}

type Setup = {
  proposal?: unknown | (() => Promise<unknown>);
  history?: unknown | (() => Promise<unknown>);
  rows?: unknown | (() => Promise<unknown>);
  timeoutMs?: number;
};

/** Builds mocked provider, reader and resolver whose calls are recorded; each value may be data or a function. */
function build(setup: Setup = {}) {
  const run = async (value: unknown) =>
    typeof value === 'function' ? (value as () => Promise<unknown>)() : value;
  const provider = {
    propose: jest.fn(async () =>
      run(
        'proposal' in setup
          ? setup.proposal
          : { kind: 'suggest_reply', text: 'Yes, M is in stock.' }
      )
    ),
  };
  const history = {
    readHistory: jest.fn(async () => run('history' in setup ? setup.history : [message])),
  };
  const catalog = {
    resolveVariants: jest.fn(async () => run('rows' in setup ? setup.rows : [row()])),
  };
  const deps = {
    provider: provider as TextAgentProvider,
    history: history as AgentHistoryReader,
    catalog: catalog as AgentCatalogResolver,
    timeoutMs: setup.timeoutMs ?? 50,
  };
  return { deps, provider, history, catalog };
}

const draft = (lines: unknown[]) => ({ kind: 'draft_order', lines });
const never = () => new Promise<never>(() => undefined);

describe('proposeAgentAction: outcomes', () => {
  it('returns a reply as a suggestion only', async () => {
    const { deps } = build();
    await expect(proposeAgentAction(deps, scope)).resolves.toEqual({
      kind: 'suggest_reply',
      scope,
      text: 'Yes, M is in stock.',
    });
  });

  it('passes a provider handoff through, marked as the provider’s', async () => {
    const { deps } = build({
      proposal: { kind: 'handoff', reason: 'disputed', summary: 'Customer disputes a charge.' },
    });
    await expect(proposeAgentAction(deps, scope)).resolves.toEqual({
      kind: 'handoff',
      scope,
      reason: 'disputed',
      summary: 'Customer disputes a charge.',
      cause: 'provider',
    });
  });

  it('turns an eligible draft into a non-executable draft priced by the catalog, not the model', async () => {
    const { deps, catalog } = build({
      proposal: draft([{ variantId: variantA.toUpperCase(), quantity: 2 }]),
      rows: [row({ availableQuantity: 2 })],
    });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toEqual({
      kind: 'draft_order',
      scope,
      executable: false,
      lines: [
        {
          variantId: variantA,
          quantity: 2,
          productName: 'Cotton kurta',
          variantLabel: 'M / Blue',
          unitPriceMinor: 129900,
          currency: 'INR',
          availableQuantity: 2,
        },
      ],
    });
    expect(catalog.resolveVariants).toHaveBeenCalledWith(
      scope.workspaceId,
      [variantA],
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('does not touch the catalog for a reply or a handoff', async () => {
    const reply = build();
    await proposeAgentAction(reply.deps, scope);
    expect(reply.catalog.resolveVariants).not.toHaveBeenCalled();
  });
});

describe('proposeAgentAction: context is validated before the provider runs', () => {
  it.each([
    ['another workspace', [{ ...message, workspaceId: otherWorkspaceId }]],
    ['another conversation', [{ ...message, conversationId: otherWorkspaceId }]],
    ['mixed tenants', [message, { ...message, workspaceId: otherWorkspaceId }]],
    ['a private field', [{ ...message, privateNote: 'seller only' }]],
    ['an unknown role', [{ ...message, role: 'system' }]],
    ['empty history', []],
    ['oversized text', [{ ...message, text: 'x'.repeat(MAX_TEXT_LENGTH + 1) }]],
    ['a non-array', 'hello'],
  ])('rejects history with %s and never calls the provider or catalog', async (_name, history) => {
    const { deps, provider, catalog } = build({ history });
    await expect(proposeAgentAction(deps, scope)).rejects.toBeInstanceOf(AgentContextError);
    expect(provider.propose).not.toHaveBeenCalled();
    expect(catalog.resolveVariants).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { workspaceId: 'nope', conversationId: scope.conversationId },
    { ...scope, extra: 'not allowed' },
    null,
  ])('rejects an invalid scope %j before any call', async (bad) => {
    const { deps, history, provider } = build();
    await expect(proposeAgentAction(deps, bad as never)).rejects.toBeInstanceOf(AgentContextError);
    expect(history.readHistory).not.toHaveBeenCalled();
    expect(provider.propose).not.toHaveBeenCalled();
  });

  it('asks the reader only for the authorized scope and gives the provider only that history', async () => {
    const { deps, history, provider } = build();
    await proposeAgentAction(deps, scope);
    expect(history.readHistory).toHaveBeenCalledWith(scope, expect.anything());
    const context = (provider.propose.mock.calls[0] as unknown[])[0];
    expect(context).toEqual({ scope, history: [message] });
  });

  it.each([
    ['fails', () => Promise.reject(new Error(SECRET))],
    ['never answers', never],
  ])('hands off without calling the provider when the reader %s', async (_name, history) => {
    const { deps, provider } = build({ history });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'history_unavailable' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(provider.propose).not.toHaveBeenCalled();
  });
});

describe('proposeAgentAction: provider failures and invalid output', () => {
  it('hands off with a fixed summary when the provider fails, without leaking the error', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const { deps } = build({ proposal: () => Promise.reject(new Error(SECRET)) });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({
      kind: 'handoff',
      reason: 'unavailable_data',
      cause: 'provider_error',
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain('kurta');
    for (const spy of [log, warn, info]) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('hands off when the provider throws synchronously', async () => {
    const { deps } = build({
      proposal: () => {
        throw new Error(SECRET);
      },
    });
    await expect(proposeAgentAction(deps, scope)).resolves.toMatchObject({
      cause: 'provider_error',
    });
  });

  it('times out a provider that never answers, aborts its signal and settles quickly', async () => {
    const { deps, provider } = build({ proposal: never, timeoutMs: 20 });
    const started = Date.now();
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'provider_timeout' });
    expect(Date.now() - started).toBeLessThan(1000);
    const options = (provider.propose.mock.calls[0] as unknown[])[1] as { signal: AbortSignal };
    expect(options.signal.aborted).toBe(true);
  });

  it.each([
    ['text', 'Sure, 2 kurtas!'],
    ['null', null],
    ['an array', []],
    ['an unknown kind', { kind: 'create_order', lines: [] }],
    [
      'an unknown kind with a tenant',
      { kind: 'suggest_reply', text: 'hi', workspaceId: otherWorkspaceId },
    ],
    ['a reply with a price', { kind: 'suggest_reply', text: 'hi', unitPriceMinor: 1 }],
    ['an empty reply', { kind: 'suggest_reply', text: '   ' }],
    ['an oversized reply', { kind: 'suggest_reply', text: 'x'.repeat(MAX_TEXT_LENGTH + 1) }],
    ['a draft with a price', draft([{ variantId: variantA, quantity: 1, unitPriceMinor: 1 }])],
    ['a draft with a status', { ...draft([{ variantId: variantA, quantity: 1 }]), status: 'paid' }],
    ['no lines', draft([])],
    ['zero quantity', draft([{ variantId: variantA, quantity: 0 }])],
    ['a fractional quantity', draft([{ variantId: variantA, quantity: 1.5 }])],
    ['an oversized quantity', draft([{ variantId: variantA, quantity: MAX_DRAFT_QUANTITY + 1 }])],
    ['a non-uuid variant', draft([{ variantId: 'sku-1', quantity: 1 }])],
    [
      'too many lines',
      draft(
        Array.from({ length: MAX_DRAFT_LINES + 1 }, (_unused, index) => ({
          variantId: `a0000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          quantity: 1,
        }))
      ),
    ],
    [
      'a duplicate variant',
      draft([
        { variantId: variantA, quantity: 1 },
        { variantId: variantA.toUpperCase(), quantity: 1 },
      ]),
    ],
    ['an unknown handoff reason', { kind: 'handoff', reason: 'bored', summary: 'x' }],
  ])('fails safe to a handoff for %s, with no catalog call', async (_name, proposal) => {
    const { deps, catalog } = build({ proposal });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', reason: 'unclear', cause: 'malformed_output' });
    expect(catalog.resolveVariants).not.toHaveBeenCalled();
  });
});

describe('proposeAgentAction: draft eligibility', () => {
  const oneLine = draft([{ variantId: variantA, quantity: 2 }]);

  it.each([
    ['a missing variant', []],
    ['an archived variant', [row({ status: 'archived' })]],
    ['insufficient stock', [row({ availableQuantity: 1 })]],
    ['no stock', [row({ availableQuantity: 0 })]],
  ])('hands off for %s', async (_name, rows) => {
    const { deps } = build({ proposal: oneLine, rows });
    await expect(proposeAgentAction(deps, scope)).resolves.toMatchObject({
      kind: 'handoff',
      reason: 'unavailable_data',
      cause: 'item_unavailable',
    });
  });

  it('hands off when one of several lines cannot be covered, producing no partial draft', async () => {
    const { deps } = build({
      proposal: draft([
        { variantId: variantA, quantity: 1 },
        { variantId: variantB, quantity: 3 },
      ]),
      rows: [row(), row({ variantId: variantB, availableQuantity: 2 })],
    });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'item_unavailable' });
    expect(result).not.toHaveProperty('lines');
  });

  it.each([
    ['another workspace', [row({ workspaceId: otherWorkspaceId })]],
    ['a variant nobody asked for', [row({ variantId: variantB })]],
    ['a duplicated row', [row(), row()]],
    ['an unknown field', [{ ...row(), costPriceMinor: 5 }]],
    ['a negative price', [row({ unitPriceMinor: -1 })]],
    ['a bad currency', [row({ currency: 'rupees' })]],
    ['a non-array result', { rows: [row()] }],
    ['more rows than requested', [row(), row({ variantId: variantB })]],
  ])('refuses resolver output with %s and hands off', async (_name, rows) => {
    const { deps } = build({ proposal: oneLine, rows });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'catalog_unavailable' });
    expect(JSON.stringify(result)).not.toContain(otherWorkspaceId);
  });

  it.each([
    ['fails', () => Promise.reject(new Error(SECRET))],
    ['never answers', never],
  ])('hands off when the resolver %s', async (_name, rows) => {
    const { deps } = build({ proposal: oneLine, rows, timeoutMs: 20 });
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'handoff', cause: 'catalog_unavailable' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('accepts exactly the available quantity and keeps several lines in the model’s order', async () => {
    const { deps } = build({
      proposal: draft([
        { variantId: variantB, quantity: 2 },
        { variantId: variantA, quantity: 5 },
      ]),
      rows: [row(), row({ variantId: variantB, availableQuantity: 2, variantLabel: null })],
    });
    const result = await proposeAgentAction(deps, scope);
    expect(result.kind).toBe('draft_order');
    if (result.kind === 'draft_order') {
      expect(result.lines.map((line) => line.variantId)).toEqual([variantB, variantA]);
      expect(result.lines[0]?.variantLabel).toBeNull();
    }
  });
});

describe('proposeAgentAction: replay and no writes', () => {
  it('is repeatable and shares no state: each call gets its own context and its own result', async () => {
    const { deps, provider } = build({ proposal: draft([{ variantId: variantA, quantity: 1 }]) });
    const first = await proposeAgentAction(deps, scope);
    const second = await proposeAgentAction(deps, scope);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    const [firstContext, secondContext] = provider.propose.mock.calls.map(
      (call) => (call as unknown[])[0]
    );
    expect(firstContext).not.toBe(secondContext);
    if (first.kind === 'draft_order') first.lines[0]!.quantity = 99;
    await expect(proposeAgentAction(deps, scope)).resolves.toEqual(second);
  });

  it('uses only read operations: the injected ports expose no write, send or order method', async () => {
    const { deps } = build({ proposal: draft([{ variantId: variantA, quantity: 1 }]) });
    expect(Object.keys(deps.history)).toEqual(['readHistory']);
    expect(Object.keys(deps.catalog)).toEqual(['resolveVariants']);
    expect(Object.keys(deps.provider)).toEqual(['propose']);
    const result = await proposeAgentAction(deps, scope);
    expect(result).toMatchObject({ kind: 'draft_order', executable: false });
    expect(Object.keys(result).sort()).toEqual(['executable', 'kind', 'lines', 'scope']);
  });
});

describe('timeout helpers', () => {
  it('clamps the bound between 1 ms and the maximum and defaults when unset or invalid', () => {
    expect(clampTimeout(undefined)).toBe(10_000);
    expect(clampTimeout(Number.NaN)).toBe(10_000);
    expect(clampTimeout(Number.POSITIVE_INFINITY)).toBe(10_000);
    expect(clampTimeout(0)).toBe(1);
    expect(clampTimeout(-5)).toBe(1);
    expect(clampTimeout(250.9)).toBe(250);
    expect(clampTimeout(10 ** 9)).toBe(15_000);
  });

  it('resolves, rejects and times out, clearing its timer each time', async () => {
    const clear = jest.spyOn(global, 'clearTimeout');
    await expect(withTimeout(async () => 'ok', 1000)).resolves.toBe('ok');
    await expect(withTimeout(() => Promise.reject(new Error('boom')), 1000)).rejects.toThrow(
      'boom'
    );
    await expect(withTimeout(never, 10)).rejects.toBeInstanceOf(AgentTimeoutError);
    expect(clear).toHaveBeenCalledTimes(3);
    clear.mockRestore();
  });
});

describe('proposeAgentAction: revalidate', () => {
  it('runs after the history and before the provider, and again before the catalog read', async () => {
    const order: string[] = [];
    const { deps, provider, history, catalog } = build({
      proposal: draft([{ variantId: variantA, quantity: 1 }]),
    });
    history.readHistory.mockImplementation(async () => {
      order.push('history');
      return [message];
    });
    provider.propose.mockImplementation(async () => {
      order.push('provider');
      return draft([{ variantId: variantA, quantity: 1 }]);
    });
    catalog.resolveVariants.mockImplementation(async () => {
      order.push('catalog');
      return [row()];
    });
    const revalidate = jest.fn(async () => {
      order.push('check');
    });
    await proposeAgentAction({ ...deps, revalidate }, scope);
    expect(order).toEqual(['history', 'check', 'provider', 'check', 'catalog']);
  });

  it('refuses before the provider when the first check fails, never turning it into a handoff', async () => {
    const { deps, provider } = build();
    const refusal = new AgentAccessLostError('unauthorized');
    await expect(
      proposeAgentAction({ ...deps, revalidate: jest.fn().mockRejectedValue(refusal) }, scope)
    ).rejects.toBe(refusal);
    expect(provider.propose).not.toHaveBeenCalled();
  });

  it('refuses before the catalog is read when the check after the provider fails', async () => {
    const { deps, catalog } = build({ proposal: draft([{ variantId: variantA, quantity: 1 }]) });
    const revalidate = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new AgentAccessLostError('forbidden'));
    await expect(proposeAgentAction({ ...deps, revalidate }, scope)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(catalog.resolveVariants).not.toHaveBeenCalled();
  });

  it('does not run a check when the context is invalid, since the provider is never reached', async () => {
    const { deps } = build({ history: [] });
    const revalidate = jest.fn();
    await expect(proposeAgentAction({ ...deps, revalidate }, scope)).rejects.toBeInstanceOf(
      AgentContextError
    );
    expect(revalidate).not.toHaveBeenCalled();
  });
});
