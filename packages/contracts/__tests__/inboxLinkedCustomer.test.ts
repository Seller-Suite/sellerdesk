import {
  inboxLinkedCustomerRequestSchema,
  inboxLinkedCustomerResponseSchema,
} from '../src/inboxLinkedCustomer';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const input = {
  expectedUserId: uuid(1),
  expectedMemberId: uuid(2),
  expectedSessionId: uuid(3),
  expectedCustomerId: uuid(4),
};
describe('linked customer strict body and bounded response', () => {
  it('requires exact actor and customer in strict body', () => {
    expect(inboxLinkedCustomerRequestSchema.parse(input)).toEqual(input);
    expect(
      inboxLinkedCustomerRequestSchema.safeParse({ ...input, expectedSessionId: 'wrong' }).success
    ).toBe(false);
    expect(inboxLinkedCustomerRequestSchema.safeParse({ ...input, token: 'private' }).success).toBe(
      false
    );
  });
  it('admits only existing masked profile fields', () => {
    const output = {
      workspaceId: uuid(9),
      userId: uuid(1),
      memberId: uuid(2),
      sessionId: uuid(3),
      conversationId: uuid(5),
      customer: {
        customerId: uuid(4),
        displayName: 'Fixture',
        phoneLast4: '1234',
        channels: ['whatsapp'],
        customerSince: '2026-01-01T00:00:00.000Z',
        tags: [],
        orders: null,
      },
    };
    expect(inboxLinkedCustomerResponseSchema.parse(output)).toEqual(output);
    expect(
      inboxLinkedCustomerResponseSchema.safeParse({ ...output, sessionToken: 'private' }).success
    ).toBe(false);
    expect(
      inboxLinkedCustomerResponseSchema.safeParse({
        ...output,
        customer: { ...output.customer, phoneE164: '+12025550123' },
      }).success
    ).toBe(false);
    expect(
      inboxLinkedCustomerResponseSchema.safeParse({
        ...output,
        customer: { ...output.customer, tags: Array(51).fill('tag') },
      }).success
    ).toBe(false);
  });
});
