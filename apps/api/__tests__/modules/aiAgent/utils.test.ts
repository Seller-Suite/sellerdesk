import { createAgentContext, validateAgentAction } from '../../../src/modules/aiAgent/utils';
import type { TextAgentProvider } from '../../../src/modules/aiAgent/types';
import { MAX_HISTORY_MESSAGES, MAX_TEXT_LENGTH } from '../../../src/modules/aiAgent/constants';

const scope = {
  workspaceId: 'a0000000-0000-4000-8000-000000000001',
  conversationId: 'a0000000-0000-4000-8000-000000000002',
};
const otherWorkspaceId = 'a0000000-0000-4000-8000-000000000003';
const variantId = 'a0000000-0000-4000-8000-000000000004';
const message = { ...scope, role: 'customer', text: ' Is this available? ' };

describe('agent request context', () => {
  it('creates an independent, bounded context for each request', () => {
    const source = { ...message };
    const first = createAgentContext(scope, [source]);
    source.text = 'different';
    const second = createAgentContext(scope, [source]);
    expect(first.history[0]?.text).toBe('Is this available?');
    expect(second.history[0]?.text).toBe('different');
    expect(first.scope).not.toBe(scope);
  });

  it.each([{ workspaceId: otherWorkspaceId }, { conversationId: variantId }])(
    'rejects mismatched history scope %j',
    (change) => {
      expect(() => createAgentContext(scope, [{ ...message, ...change }])).toThrow(
        'Agent history scope mismatch'
      );
    }
  );

  it.each(
    [
      [],
      Array.from({ length: MAX_HISTORY_MESSAGES + 1 }, () => message),
      [{ ...message, role: 'system' }],
      [{ ...message, text: 'x'.repeat(MAX_TEXT_LENGTH + 1) }],
      [{ ...message, privateNote: 'not for the agent' }],
      [{ ...message, text: '   ' }],
    ].map((history) => ({ history }))
  )('rejects malformed, private or unbounded history', ({ history }) => {
    expect(() => createAgentContext(scope, history)).toThrow();
  });
});

describe('agent proposals', () => {
  it('accepts a provider-independent proposal but binds scope outside the provider', async () => {
    const provider: TextAgentProvider = {
      propose: async () => ({ kind: 'suggest_reply', text: 'Please confirm the size.' }),
    };
    const proposal = await provider.propose(createAgentContext(scope, [message]));
    expect(validateAgentAction(scope, proposal)).toEqual({
      scope,
      action: { kind: 'suggest_reply', text: 'Please confirm the size.' },
    });
  });

  it('accepts a draft without making a real order, or a handoff', () => {
    const draft = { kind: 'draft_order', lines: [{ variantId, quantity: 2 }] };
    const handoff = { kind: 'handoff', reason: 'disputed', summary: 'Seller review needed' };
    expect(validateAgentAction(scope, draft)).toEqual({ scope, action: draft });
    expect(validateAgentAction(scope, handoff)).toEqual({ scope, action: handoff });
  });

  it.each([
    { kind: 'send_reply', text: 'hi' },
    { kind: 'suggest_reply', text: 'hi', workspaceId: otherWorkspaceId },
    { kind: 'suggest_reply', text: ' ' },
    { kind: 'suggest_reply', text: 'x'.repeat(MAX_TEXT_LENGTH + 1) },
    { kind: 'draft_order', lines: [{ variantId, quantity: 0 }] },
    { kind: 'draft_order', lines: [{ variantId, quantity: 1.5 }] },
    { kind: 'draft_order', lines: [{ variantId, quantity: 1001 }] },
    { kind: 'draft_order', lines: [{ variantId, quantity: 1, unitPriceMinor: 1 }] },
    { kind: 'draft_order', lines: [{ variantId, quantity: 1 }], paid: true },
    { kind: 'draft_order', lines: [{ variantId, quantity: 1 }], confirmed: true },
    { kind: 'draft_order', lines: [] },
    { kind: 'handoff', reason: 'invented', summary: 'invalid' },
    { kind: 'handoff', reason: 'sensitive', summary: 'invalid', conversationId: variantId },
    null,
  ])('rejects unauthorized or invalid proposal %j', (proposal) => {
    expect(() => validateAgentAction(scope, proposal)).toThrow();
  });

  it('rejects duplicate draft variants', () => {
    expect(() =>
      validateAgentAction(scope, {
        kind: 'draft_order',
        lines: [
          { variantId, quantity: 1 },
          { variantId: variantId.toUpperCase(), quantity: 2 },
        ],
      })
    ).toThrow('Duplicate draft variant');
  });
});
