import { STOCK_REASON_MAX_LENGTH } from '../src/orders/constants';
import {
  registeredWriterAckSchema,
  registeredWriterCommandSchema,
  registeredWriterRequestSchema,
} from '../src/registeredWriter';

const id = '123e4567-e89b-42d3-a456-426614174000';
const token = { operationId: id, fingerprint: 'a'.repeat(64), expectedMemberId: id };

describe('registered writer wire contract', () => {
  const commands = [
    {
      kind: 'manual_order_create',
      input: {
        customerId: id,
        fulfilmentMethod: 'pickup',
        lines: [{ variantId: id, quantity: 1 }],
      },
    },
    { kind: 'product_create', input: { name: 'TEST', variants: [{ salePriceMinor: 100 }] } },
    { kind: 'stock_adjustment', variantId: id, input: { quantity: 1, reason: 'TEST' } },
    {
      kind: 'payment_record',
      orderId: id,
      input: { kind: 'payment', amountMinor: 100, method: 'upi' },
    },
    {
      kind: 'refund_record',
      orderId: id,
      input: { kind: 'refund', amountMinor: 100, method: 'upi' },
    },
  ];
  it.each(commands)('validates whole existing feature payload for $kind', (cmd) => {
    expect(registeredWriterCommandSchema.safeParse(cmd).success).toBe(true);
    expect(registeredWriterRequestSchema.safeParse({ ...cmd, ...token }).success).toBe(true);
    expect(
      registeredWriterRequestSchema.safeParse({ ...cmd, ...token, idempotencyKey: id }).success
    ).toBe(false);
    expect(
      registeredWriterRequestSchema.safeParse({
        ...cmd,
        ...token,
        expectedMemberId: id.toUpperCase(),
      }).success
    ).toBe(false);
  });
  it('binds ledger kind to dispatch kind, refuses actor payload and extra target', () => {
    expect(
      registeredWriterCommandSchema.safeParse({ ...commands[3], kind: 'refund_record' }).success
    ).toBe(false);
    expect(registeredWriterCommandSchema.safeParse({ ...commands[0], orderId: id }).success).toBe(
      false
    );
    expect(registeredWriterCommandSchema.safeParse({ ...commands[1], userId: id }).success).toBe(
      false
    );
  });
  it('aborts oversized stock reason validation before the bounded contact-detail check', () => {
    const stock = {
      kind: 'stock_adjustment',
      variantId: id,
      input: { quantity: 1, reason: 'x'.repeat(STOCK_REASON_MAX_LENGTH) + '@x' },
    };
    const parsed = registeredWriterRequestSchema.safeParse({ ...stock, ...token });
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('Expected invalid stock reason');
    expect(parsed.error.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'too_big', path: ['input', 'reason'] },
    ]);
    expect(
      registeredWriterCommandSchema.safeParse({
        ...stock,
        input: { quantity: 1, reason: 'x'.repeat(STOCK_REASON_MAX_LENGTH) },
      }).success
    ).toBe(true);
    const contact = registeredWriterCommandSchema.safeParse({
      ...stock,
      input: { quantity: 1, reason: 'x@y' },
    });
    expect(contact.success).toBe(false);
    if (contact.success) throw new Error('Expected contact detail refusal');
    expect(contact.error.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'custom', path: ['input', 'reason'] },
    ]);
  });

  it('only permits private exact acknowledgement shape, never business result or terminal receipt', () => {
    const ack = {
      operationId: id,
      fingerprint: token.fingerprint,
      kind: 'product_create',
      workspaceId: id,
      memberId: id,
      ack: 'dispatched',
    };
    expect(registeredWriterAckSchema.safeParse(ack).success).toBe(true);
    expect(registeredWriterAckSchema.safeParse({ ...ack, status: 'committed' }).success).toBe(
      false
    );
    expect(registeredWriterAckSchema.safeParse({ ...ack, ack: 'committed' }).success).toBe(false);
  });
});
