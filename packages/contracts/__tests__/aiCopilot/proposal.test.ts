import {
  AI_COPILOT_DRAFT_MAX_LINES,
  AI_COPILOT_TEXT_MAX_LENGTH,
  aiCopilotProposalResponseSchema,
  aiCopilotProposalSchema,
} from '../../src';

const scope = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  conversationId: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
};
const line = {
  variantId: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
  quantity: 2,
  productName: 'TEST-ONLY Kurta',
  variantLabel: 'Blue / M',
  unitPriceMinor: 129900,
  currency: 'INR',
  availableQuantity: 4,
};
const reply = { kind: 'suggest_reply', scope, text: 'TEST-ONLY reply' };
const draft = { kind: 'draft_order', scope, executable: false, lines: [line] };
const handoff = {
  kind: 'handoff',
  scope,
  reason: 'unclear',
  summary: 'TEST-ONLY summary',
  cause: 'provider',
};

describe('aiCopilotProposalSchema', () => {
  it.each([reply, draft, handoff])('accepts a valid %#', (proposal) => {
    expect(aiCopilotProposalSchema.parse(proposal)).toEqual(proposal);
  });

  it('trims reply text and rejects empty, blank and oversized text', () => {
    expect(aiCopilotProposalSchema.parse({ ...reply, text: '  hi  ' })).toMatchObject({
      text: 'hi',
    });
    expect(aiCopilotProposalSchema.safeParse({ ...reply, text: '   ' }).success).toBe(false);
    expect(
      aiCopilotProposalSchema.safeParse({
        ...reply,
        text: 'a'.repeat(AI_COPILOT_TEXT_MAX_LENGTH + 1),
      }).success
    ).toBe(false);
  });

  it('never accepts an executable draft order', () => {
    expect(aiCopilotProposalSchema.safeParse({ ...draft, executable: true }).success).toBe(false);
    expect(aiCopilotProposalSchema.safeParse({ ...draft, executable: undefined }).success).toBe(
      false
    );
  });

  it.each([
    ['unknown field on a reply', { ...reply, send: true }],
    ['unknown field on a line', { ...draft, lines: [{ ...line, status: 'confirmed' }] }],
    ['unknown kind', { kind: 'send_message', scope, text: 'hi' }],
    ['no lines', { ...draft, lines: [] }],
    [
      'too many lines',
      { ...draft, lines: Array.from({ length: AI_COPILOT_DRAFT_MAX_LINES + 1 }, () => line) },
    ],
    ['zero quantity', { ...draft, lines: [{ ...line, quantity: 0 }] }],
    ['fractional price', { ...draft, lines: [{ ...line, unitPriceMinor: 10.5 }] }],
    ['negative stock', { ...draft, lines: [{ ...line, availableQuantity: -1 }] }],
    ['lowercase currency', { ...draft, lines: [{ ...line, currency: 'inr' }] }],
    ['missing scope', { kind: 'suggest_reply', text: 'hi' }],
    ['bad scope id', { ...reply, scope: { ...scope, conversationId: 'x' } }],
    ['unknown handoff cause', { ...handoff, cause: 'because' }],
    ['unknown handoff reason', { ...handoff, reason: 'because' }],
  ])('rejects %s', (_name, value) => {
    expect(aiCopilotProposalSchema.safeParse(value).success).toBe(false);
  });
});

describe('aiCopilotProposalResponseSchema', () => {
  const response = { proposal: reply, draftOnly: true, generatedAt: '2026-12-30T10:00:00.000Z' };

  it('accepts a draft-only response', () => {
    expect(aiCopilotProposalResponseSchema.parse(response)).toEqual(response);
  });

  it.each([
    ['draftOnly false', { ...response, draftOnly: false }],
    ['draftOnly missing', { proposal: reply, generatedAt: response.generatedAt }],
    ['bad timestamp', { ...response, generatedAt: 'yesterday' }],
    ['extra field', { ...response, sent: true }],
  ])('rejects %s', (_name, value) => {
    expect(aiCopilotProposalResponseSchema.safeParse(value).success).toBe(false);
  });
});
