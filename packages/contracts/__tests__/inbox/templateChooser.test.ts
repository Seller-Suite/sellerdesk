import {
  TEMPLATE_CURSOR_MAX_LENGTH,
  approvedTemplateSchema,
  templateChooserQuerySchema,
  templateChooserResponseSchema,
  templatePreviewRequestSchema,
  templatePreviewResponseSchema,
  templateSelectionSchema,
} from '../../src';

const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const template = {
  id: '44444444-4444-4444-8444-444444444444',
  revision: '2026-05-01T10:00:00.000Z',
  name: 'test_only_greeting',
  language: 'en',
  category: null,
  headerText: null,
  bodyText: 'Hello {{1}}',
  footerText: null,
  buttons: [],
  parameterCount: 1,
  sendable: true,
  unsupportedReason: null,
};

describe('templateChooserQuerySchema', () => {
  it('accepts text values and turns the limit into a number', () => {
    expect(
      templateChooserQuerySchema.parse({
        language: 'en_US',
        q: ' hi ',
        limit: '25',
        cursor: 'a_-1',
      })
    ).toEqual({ language: 'en_US', q: 'hi', limit: 25, cursor: 'a_-1' });
    expect(templateChooserQuerySchema.parse({})).toEqual({});
    expect(templateChooserQuerySchema.parse({ name: 'test_only_greeting' })).toEqual({
      name: 'test_only_greeting',
    });
  });

  it.each([
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { q: '' },
    { q: '   ' },
    { q: 'a\0b' },
    { q: 'x'.repeat(101) },
    { name: '' },
    { name: 'x'.repeat(513) },
    { language: '' },
    { language: 'x'.repeat(33) },
    { cursor: 'not base64!' },
    { status: 'PENDING' },
  ])('rejects %j', (query) => {
    expect(templateChooserQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('page token length', () => {
  it('accepts the longest token and rejects one more character', () => {
    const longest = 'a'.repeat(TEMPLATE_CURSOR_MAX_LENGTH);
    expect(templateChooserQuerySchema.safeParse({ cursor: longest }).success).toBe(true);
    expect(templateChooserQuerySchema.safeParse({ cursor: longest + 'a' }).success).toBe(false);
  });
});

describe('response and selection schemas', () => {
  it('describes one approved template and a channel page', () => {
    expect(approvedTemplateSchema.parse(template)).toEqual(template);
    const page = {
      channel: { id: CHANNEL_ID, type: 'whatsapp', status: 'connected' },
      items: [template],
      cursor: null,
      languages: ['en'],
      lastSyncedAt: '2026-05-01T10:00:00.000Z',
    };
    expect(templateChooserResponseSchema.parse(page)).toEqual(page);
  });

  it('rejects an Instagram channel, an unknown status and an unknown unsupported reason', () => {
    const page = {
      channel: { id: CHANNEL_ID, type: 'whatsapp', status: 'connected' },
      items: [],
      cursor: null,
      languages: [],
      lastSyncedAt: null,
    };
    expect(
      templateChooserResponseSchema.safeParse({
        ...page,
        channel: { ...page.channel, type: 'instagram' },
      }).success
    ).toBe(false);
    expect(
      templateChooserResponseSchema.safeParse({
        ...page,
        channel: { ...page.channel, status: 'paused' },
      }).success
    ).toBe(false);
    expect(
      approvedTemplateSchema.safeParse({ ...template, unsupportedReason: 'whatever' }).success
    ).toBe(false);
    expect(approvedTemplateSchema.safeParse({ ...template, revision: 'yesterday' }).success).toBe(
      false
    );
  });

  it('allows only an identity as a selection, never parameters or content', () => {
    const selection = { channelId: CHANNEL_ID, name: 'test_only_greeting', language: 'en' };
    expect(templateSelectionSchema.parse(selection)).toEqual(selection);
    expect(templateSelectionSchema.safeParse({ ...selection, params: ['a'] }).success).toBe(false);
    expect(templateSelectionSchema.safeParse({ ...selection, channelId: 'x' }).success).toBe(false);
  });
});

describe('actor-bound template preview schemas', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const sessionId = '22222222-2222-4222-8222-222222222223';
  const memberId = '33333333-3333-4333-8333-333333333333';
  const conversationId = '55555555-5555-4555-8555-555555555555';
  const workspaceId = '66666666-6666-4666-8666-666666666666';
  const request = {
    expectedUserId: userId,
    expectedSessionId: sessionId,
    expectedMemberId: memberId,
    expectedConversationId: conversationId,
    expectedPermissions: ['inbox.read'],
    q: ' greeting ',
    limit: '25',
  };
  const response = {
    channel: { id: CHANNEL_ID, type: 'whatsapp', status: 'connected' },
    items: [template],
    cursor: null,
    languages: ['en'],
    lastSyncedAt: null,
    workspaceId,
    userId,
    sessionId,
    memberId,
    conversationId,
    permissions: ['inbox.read'],
  };

  it('accepts current unique read permissions and preserves the original query normalization', () => {
    expect(templatePreviewRequestSchema.parse(request)).toEqual({
      ...request,
      q: 'greeting',
      limit: 25,
    });
    expect(templatePreviewResponseSchema.parse(response)).toEqual(response);
    expect(
      templatePreviewRequestSchema.safeParse({
        ...request,
        expectedPermissions: ['inbox.read', 'inbox.reply'],
      }).success
    ).toBe(true);
    expect(
      templatePreviewResponseSchema.safeParse({
        ...response,
        permissions: ['inbox.read', 'inbox.reply'],
      }).success
    ).toBe(true);
  });

  it.each([
    { permissions: ['inbox.reply'] },
    { permissions: ['inbox.read', 'inbox.read'] },
    { permissions: [] },
    { permissions: ['unknown.permission'] },
  ])('rejects missing, duplicate or invalid permission claims: %j', ({ permissions }) => {
    expect(
      templatePreviewRequestSchema.safeParse({ ...request, expectedPermissions: permissions })
        .success
    ).toBe(false);
    expect(templatePreviewResponseSchema.safeParse({ ...response, permissions }).success).toBe(
      false
    );
  });

  it('rejects extra credential or provider data at every strict preview boundary', () => {
    expect(
      templatePreviewRequestSchema.safeParse({ ...request, credential: 'TEST-ONLY' }).success
    ).toBe(false);
    expect(
      templatePreviewResponseSchema.safeParse({ ...response, credential: 'TEST-ONLY' }).success
    ).toBe(false);
    expect(
      templatePreviewResponseSchema.safeParse({
        ...response,
        channel: { ...response.channel, providerId: 'TEST-ONLY' },
      }).success
    ).toBe(false);
    expect(
      templatePreviewResponseSchema.safeParse({
        ...response,
        items: [{ ...template, providerId: 'TEST-ONLY' }],
      }).success
    ).toBe(false);
    expect(
      templatePreviewResponseSchema.safeParse({
        ...response,
        items: [{ ...template, buttons: [{ type: 'URL', text: 'Open', target: 'TEST-ONLY' }] }],
      }).success
    ).toBe(false);
  });
});
