import {
  quickReplyItemSchema,
  quickReplyReadRequestSchema,
  quickReplyReadResponseSchema,
} from '../src/quickReplies';

const id = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const item = {
  id,
  shortcut: 'hours',
  body: 'Saved reply',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
describe('read-only quick reply contract', () => {
  it('validates scope and trims only search text', () => {
    expect(
      quickReplyReadRequestSchema.parse({
        expectedMemberId: id,
        expectedSessionId: id,
        expectedUserId: id,
        search: '  hours  ',
      })
    ).toEqual({
      expectedMemberId: id,
      expectedSessionId: id,
      expectedUserId: id,
      search: 'hours',
      limit: 50,
    });
  });
  it.each([
    { expectedMemberId: 'wrong' },
    { limit: 101 },
    { cursor: '/hours' },
    { search: 'x'.repeat(101) },
    { writesEnabled: true },
  ])('rejects invalid input %p', (fields) => {
    expect(
      quickReplyReadRequestSchema.safeParse({
        expectedMemberId: id,
        expectedSessionId: id,
        expectedUserId: id,
        ...fields,
      }).success
    ).toBe(false);
  });
  it('keeps plain text exactly, refuses null bytes and excessive length', () => {
    expect(quickReplyItemSchema.parse({ ...item, body: '  Text  ' }).body).toBe('  Text  ');
    expect(quickReplyItemSchema.safeParse({ ...item, body: 'a\u0000' }).success).toBe(false);
    expect(quickReplyItemSchema.safeParse({ ...item, body: '😀'.repeat(4001) }).success).toBe(
      false
    );
  });
  it('requires current read permission and refuses provider-shaped extra content', () => {
    const result = {
      workspaceId: id,
      sessionId: id,
      userId: id,
      memberId: id,
      permissions: ['inbox.read'],
      items: [item],
      nextCursor: null,
    };
    expect(quickReplyReadResponseSchema.safeParse(result).success).toBe(true);
    expect(quickReplyReadResponseSchema.safeParse({ ...result, permissions: [] }).success).toBe(
      false
    );
    expect(
      quickReplyReadResponseSchema.safeParse({ ...result, items: [{ ...item, approved: true }] })
        .success
    ).toBe(false);
  });
});
