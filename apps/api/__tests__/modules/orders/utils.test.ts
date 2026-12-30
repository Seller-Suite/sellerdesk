import type { orderItems, orders } from '@repo/database';
import { OrderDomainError, type CreateManualOrderInput } from '@repo/contracts';

import { OrderRequestError } from '../../../src/modules/orders/errors';
import {
  decodeOrderCursor,
  encodeOrderCursor,
  hashOrderRequest,
  normalizeOrderInput,
  toOrderRecord,
  toValidationError,
} from '../../../src/modules/orders/utils';

const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const MEMBER = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const input: CreateManualOrderInput = {
  customerId: '1D2C3B4A-5E6F-4A7B-8C9D-0E1F2A3B4C5D',
  conversationId: '2D2C3B4A-5E6F-4A7B-8C9D-0E1F2A3B4C5D',
  lines: [{ variantId: '7D1C2B3A-4E5F-4A6B-8C7D-9E0F1A2B3C4D', quantity: 2, discountMinor: 0 }],
  shippingMinor: 0,
  shippingAddress: {
    recipientName: 'Asha Rao',
    phone: '+919812345678',
    line1: '12 MG Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'IN',
  },
};

describe('normalizeOrderInput and hashOrderRequest', () => {
  it('lowercases every id and keeps other text as sent', () => {
    const normalized = normalizeOrderInput({ ...input, notes: 'Gift Wrap' });
    expect(normalized.customerId).toBe(input.customerId.toLowerCase());
    expect(normalized.conversationId).toBe(input.conversationId!.toLowerCase());
    expect(normalized.lines[0]!.variantId).toBe(input.lines[0]!.variantId.toLowerCase());
    expect(normalized.notes).toBe('Gift Wrap');
    expect(
      normalizeOrderInput({ ...input, conversationId: undefined }).conversationId
    ).toBeUndefined();
  });

  it('hashes the same request to the same 64-hex digest whatever the id case', () => {
    const lower = hashOrderRequest(WORKSPACE, MEMBER, normalizeOrderInput(input));
    expect(lower).toMatch(/^[0-9a-f]{64}$/);
    expect(
      hashOrderRequest(WORKSPACE.toUpperCase(), MEMBER.toUpperCase(), normalizeOrderInput(input))
    ).toBe(lower);
  });

  it('hashes a courier request the same with the method omitted or explicit, and a different method differently', () => {
    const omitted = hashOrderRequest(WORKSPACE, MEMBER, normalizeOrderInput(input));
    const explicit = hashOrderRequest(
      WORKSPACE,
      MEMBER,
      normalizeOrderInput({ ...input, fulfilmentMethod: 'courier' })
    );
    const local = hashOrderRequest(
      WORKSPACE,
      MEMBER,
      normalizeOrderInput({ ...input, fulfilmentMethod: 'local_delivery' })
    );
    expect(explicit).toBe(omitted);
    expect(local).not.toBe(omitted);
  });

  it('changes with the workspace, the acting member and the request', () => {
    const base = hashOrderRequest(WORKSPACE, MEMBER, normalizeOrderInput(input));
    expect(
      hashOrderRequest(
        WORKSPACE,
        '9a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        normalizeOrderInput(input)
      )
    ).not.toBe(base);
    expect(
      hashOrderRequest('9f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60', MEMBER, normalizeOrderInput(input))
    ).not.toBe(base);
    expect(
      hashOrderRequest(WORKSPACE, MEMBER, normalizeOrderInput({ ...input, notes: 'different' }))
    ).not.toBe(base);
  });
});

describe('toValidationError', () => {
  it('turns a domain failure into a field error and rethrows anything else', () => {
    expect.assertions(3);
    try {
      toValidationError(new OrderDomainError('AMOUNT_OUT_OF_RANGE', 'Too big.'), 'totals');
    } catch (error) {
      expect(error).toBeInstanceOf(OrderRequestError);
      expect((error as OrderRequestError).fields).toEqual({ totals: 'Too big.' });
    }
    expect(() => toValidationError(new Error('boom'), 'totals')).toThrow('boom');
  });
});

describe('toOrderRecord', () => {
  const when = new Date('2026-12-28T10:00:00.000Z');
  const order = {
    id: 'o1',
    workspaceId: 'w1',
    orderSequence: 1,
    orderNumber: 'ORD-000001',
    customerId: 'c1',
    conversationId: null,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'courier',
    subtotalMinor: 100,
    discountMinor: 0,
    taxMinor: 5,
    shippingMinor: 0,
    totalMinor: 105,
    shipRecipientName: 'Asha',
    shipPhone: '+919812345678',
    shipLine1: 'l1',
    shipLine2: null,
    shipCity: 'c',
    shipState: 's',
    shipPostalCode: '560001',
    shipCountry: 'IN',
    notes: null,
    internalNote: null,
    createdByMemberId: 'm1',
    idempotencyKey: 'k',
    requestHash: 'h',
    version: 1,
    createdAt: when,
    updatedAt: when,
  } as unknown as typeof orders.$inferSelect;

  it('maps rows to the stored record, omitting an empty second address line', () => {
    const record = toOrderRecord(order, []);
    expect(record.shippingAddress?.line2).toBeUndefined();
    expect(record.createdAt).toBe(when.toISOString());
    expect(record.items).toEqual([]);
    const withLine2 = toOrderRecord({ ...order, shipLine2: 'Flat 2' }, [
      {
        id: 'i1',
        variantId: 'v1',
        productName: 'p',
        variantLabel: null,
        sku: null,
        quantity: 1,
        unitPriceMinor: 100,
        purchasePriceMinor: 60,
        taxBasisPoints: 500,
        discountMinor: 0,
        grossMinor: 100,
        netMinor: 100,
        taxMinor: 5,
        totalMinor: 105,
      } as unknown as typeof orderItems.$inferSelect,
    ]);
    expect(withLine2.shippingAddress?.line2).toBe('Flat 2');
    expect(withLine2.items[0]).toMatchObject({ lineId: 'i1', purchasePriceMinor: 60 });
  });

  it('maps a pickup or counter row with no address to a null address and keeps its method', () => {
    const noAddress = {
      fulfilmentMethod: 'pickup' as const,
      shipRecipientName: null,
      shipPhone: null,
      shipLine1: null,
      shipLine2: null,
      shipCity: null,
      shipState: null,
      shipPostalCode: null,
      shipCountry: null,
    };
    const record = toOrderRecord({ ...order, ...noAddress }, []);
    expect(record.shippingAddress).toBeNull();
    expect(record.fulfilmentMethod).toBe('pickup');
    expect(toOrderRecord(order, []).fulfilmentMethod).toBe('courier');
  });

  it('treats a row with only part of an address as having none rather than inventing one', () => {
    expect(toOrderRecord({ ...order, shipCity: null }, []).shippingAddress).toBeNull();
  });

  it('refuses a row without an order number', () => {
    expect(() => toOrderRecord({ ...order, orderNumber: null }, [])).toThrow(
      'order_number_missing'
    );
  });
});

describe('order cursor', () => {
  it('round-trips an order sequence through an opaque base64url token', () => {
    const token = encodeOrderCursor(1234);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeOrderCursor(token)).toBe(1234);
    expect(decodeOrderCursor(encodeOrderCursor(2_147_483_647))).toBe(2_147_483_647);
  });

  it.each([
    ['garbage characters', 'not a cursor!'],
    ['an empty token', ''],
    ['non-JSON bytes', Buffer.from('hello').toString('base64url')],
    ['another cursor version', Buffer.from('{"v":2,"s":5}').toString('base64url')],
    ['a missing sequence', Buffer.from('{"v":1}').toString('base64url')],
    ['a zero sequence', Buffer.from('{"v":1,"s":0}').toString('base64url')],
    ['a negative sequence', Buffer.from('{"v":1,"s":-3}').toString('base64url')],
    ['a fractional sequence', Buffer.from('{"v":1,"s":1.5}').toString('base64url')],
    ['an oversized sequence', Buffer.from('{"v":1,"s":2147483648}').toString('base64url')],
    ['a string sequence', Buffer.from('{"v":1,"s":"5"}').toString('base64url')],
    ['an extra key', Buffer.from('{"v":1,"s":5,"w":"x"}').toString('base64url')],
    ['a non-canonical encoding', encodeOrderCursor(5) + 'A'],
  ])('rejects %s', (_label, token) => {
    expect(decodeOrderCursor(token)).toBeNull();
  });
});
