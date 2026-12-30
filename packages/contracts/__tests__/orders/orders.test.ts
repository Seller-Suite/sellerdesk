import {
  addressSnapshotSchema,
  canonicalizeCreateOrderInput,
  createManualOrderInputSchema,
  FULFILMENT_ADDRESS_MESSAGES,
  FULFILMENT_METHODS,
  fulfilmentMethodNeedsAddress,
  fulfilmentMethodSchema,
  orderRecordSchema,
  OrderDomainError,
  orderVersionPreconditionSchema,
  restockReturnInputSchema,
  publicOrderSchema,
  resolveFulfilmentMethod,
  toPublicOrder,
  type OrderRecord,
} from '../../src';

/** A valid v4 UUID built from one repeated hex digit. */
const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

const address = {
  recipientName: 'Test Recipient',
  phone: '+12025550123',
  line1: '1 Example Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  country: 'IN',
};

const input = {
  customerId: ID('1'),
  lines: [{ variantId: ID('2'), quantity: 2 }],
  shippingAddress: address,
};

const item = {
  lineId: ID('3'),
  variantId: ID('2'),
  productName: 'Cotton kurta',
  variantLabel: 'M / Blue',
  sku: 'KUR-M-BL',
  quantity: 2,
  unitPriceMinor: 10_000,
  taxBasisPoints: 500,
  discountMinor: 0,
  grossMinor: 20_000,
  netMinor: 20_000,
  taxMinor: 1_000,
  totalMinor: 21_000,
};

const record: OrderRecord = {
  id: ID('4'),
  version: 3,
  orderNumber: 'ORD-0001',
  customerId: ID('1'),
  conversationId: null,
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [{ ...item, purchasePriceMinor: 6_000 }],
  totals: {
    subtotalMinor: 20_000,
    discountMinor: 0,
    taxMinor: 1_000,
    shippingMinor: 0,
    totalMinor: 21_000,
  },
  shippingAddress: address,
  notes: null,
  createdAt: '2026-12-28T10:00:00.000Z',
  updatedAt: '2026-12-28T10:00:00.000Z',
  workspaceId: ID('5'),
  createdByMemberId: ID('6'),
  idempotencyKey: 'key-1',
  requestHash: 'abc123',
  internalNote: 'VIP, handle with care',
};

describe('addressSnapshotSchema', () => {
  it('accepts an Indian address with a six-digit PIN and a foreign address with free-form code', () => {
    expect(addressSnapshotSchema.safeParse(address).success).toBe(true);
    expect(
      addressSnapshotSchema.safeParse({
        ...address,
        country: 'GB',
        postalCode: 'SW1A 1AA',
        line2: 'Flat 2',
      }).success
    ).toBe(true);
  });

  it.each([
    ['bad PIN', { ...address, postalCode: '56001' }],
    ['PIN starting with zero', { ...address, postalCode: '060001' }],
    ['bad phone', { ...address, phone: '2025550123' }],
    ['bad country code', { ...address, country: 'india' }],
    ['blank name', { ...address, recipientName: '  ' }],
    ['unknown field', { ...address, landmark: 'x' }],
  ])('rejects %s', (_label, value) => {
    expect(addressSnapshotSchema.safeParse(value).success).toBe(false);
  });
});

describe('createManualOrderInputSchema', () => {
  it('applies money defaults and leaves the currency to the workspace', () => {
    const parsed = createManualOrderInputSchema.parse(input);
    expect(parsed.currency).toBeUndefined();
    expect(parsed.shippingMinor).toBe(0);
    expect(parsed.lines[0]?.discountMinor).toBe(0);
  });

  it('accepts a conversation link, notes and a price override', () => {
    const parsed = createManualOrderInputSchema.parse({
      ...input,
      conversationId: ID('7'),
      notes: '  Gift wrap  ',
      shippingMinor: 4_900,
      lines: [{ variantId: ID('2'), quantity: 1, unitPriceMinor: 9_900, discountMinor: 100 }],
    });
    expect(parsed.notes).toBe('Gift wrap');
  });

  it.each([
    ['client workspace id', { ...input, workspaceId: ID('5') }],
    ['client total', { ...input, totalMinor: 1 }],
    ['client status', { ...input, status: 'confirmed' }],
    ['client payment status', { ...input, paymentStatus: 'paid' }],
    ['client order number', { ...input, orderNumber: 'ORD-9' }],
    ['client tax rate on a line', { ...input, lines: [{ ...input.lines[0], taxBasisPoints: 0 }] }],
    [
      'client cost price on a line',
      { ...input, lines: [{ ...input.lines[0], purchasePriceMinor: 1 }] },
    ],
    ['float quantity', { ...input, lines: [{ variantId: ID('2'), quantity: 1.5 }] }],
    ['zero quantity', { ...input, lines: [{ variantId: ID('2'), quantity: 0 }] }],
    [
      'float price',
      { ...input, lines: [{ variantId: ID('2'), quantity: 1, unitPriceMinor: 99.5 }] },
    ],
    ['negative shipping', { ...input, shippingMinor: -1 }],
    ['unsupported currency', { ...input, currency: 'USD' }],
    ['no lines', { ...input, lines: [] }],
    ['too many lines', { ...input, lines: Array(101).fill(input.lines[0]) }],
    ['missing customer', { ...input, customerId: undefined }],
    ['non-uuid variant', { ...input, lines: [{ variantId: 'sku-1', quantity: 1 }] }],
  ])('rejects %s', (_label, value) => {
    expect(createManualOrderInputSchema.safeParse(value).success).toBe(false);
  });
});

describe('public order privacy', () => {
  it('returns exactly the allowlisted fields and no tenant, actor, idempotency or cost data', () => {
    const publicOrder = toPublicOrder(record);
    expect(Object.keys(publicOrder).sort()).toEqual(
      [
        'id',
        'version',
        'orderNumber',
        'customerId',
        'conversationId',
        'currency',
        'status',
        'paymentStatus',
        'fulfilmentStatus',
        'returnStatus',
        'fulfilmentMethod',
        'items',
        'totals',
        'shippingAddress',
        'notes',
        'createdAt',
        'updatedAt',
      ].sort()
    );
    expect(Object.keys(publicOrder.items[0] ?? {})).not.toContain('purchasePriceMinor');
    const serialized = JSON.stringify(publicOrder);
    for (const secret of [
      'workspaceId',
      'createdByMemberId',
      'idempotencyKey',
      'requestHash',
      'internalNote',
      'purchasePriceMinor',
      'abc123',
      'VIP',
      ID('5'),
      ID('6'),
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toMatch(/outstanding|balance/i);
  });

  it('drops internal columns added later because the response is built from an allowlist', () => {
    const withExtra = { ...record, supplierCostCentre: 'secret' } as OrderRecord;
    expect(JSON.stringify(toPublicOrder(withExtra))).not.toContain('secret');
  });

  it('rejects a public response that carries an internal field', () => {
    expect(
      publicOrderSchema.safeParse({ ...toPublicOrder(record), workspaceId: ID('5') }).success
    ).toBe(false);
    expect(orderRecordSchema.safeParse(record).success).toBe(true);
    expect(orderRecordSchema.safeParse({ ...record, workspaceId: 'x' }).success).toBe(false);
  });
});

describe('canonicalizeCreateOrderInput', () => {
  it('is the same for equal requests however their keys are ordered', () => {
    const reordered = {
      shippingAddress: { ...address, city: address.city },
      lines: [{ quantity: 2, variantId: ID('2') }],
      customerId: ID('1'),
    };
    expect(canonicalizeCreateOrderInput(reordered)).toBe(canonicalizeCreateOrderInput(input));
  });

  it('treats a default and its explicit value as the same request', () => {
    expect(canonicalizeCreateOrderInput({ ...input, shippingMinor: 0 })).toBe(
      canonicalizeCreateOrderInput(input)
    );
  });

  it('changes when quantity, line order or customer changes', () => {
    const base = canonicalizeCreateOrderInput(input);
    expect(
      canonicalizeCreateOrderInput({ ...input, lines: [{ variantId: ID('2'), quantity: 3 }] })
    ).not.toBe(base);
    expect(canonicalizeCreateOrderInput({ ...input, customerId: ID('8') })).not.toBe(base);
    const two = {
      ...input,
      lines: [
        { variantId: ID('2'), quantity: 1 },
        { variantId: ID('9'), quantity: 1 },
      ],
    };
    const swapped = { ...two, lines: [...two.lines].reverse() };
    expect(canonicalizeCreateOrderInput(swapped)).not.toBe(canonicalizeCreateOrderInput(two));
  });

  it('refuses to canonicalize an invalid request', () => {
    expect(() => canonicalizeCreateOrderInput({ ...input, shippingMinor: 1.5 })).toThrow();
    expect(OrderDomainError.name).toBe('OrderDomainError');
  });
});

describe('OrderDomainError', () => {
  it('carries a stable code and name', () => {
    const error = new OrderDomainError('OVERPAYMENT', 'x');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('OVERPAYMENT');
    expect(error.name).toBe('OrderDomainError');
  });
});

describe('order version precondition', () => {
  it('accepts a positive whole expectedVersion and nothing else', () => {
    expect(orderVersionPreconditionSchema.parse({ expectedVersion: 4 })).toEqual({
      expectedVersion: 4,
    });
    for (const value of [
      {},
      { expectedVersion: 0 },
      { expectedVersion: -1 },
      { expectedVersion: 1.5 },
      { expectedVersion: '4' },
      { expectedVersion: null },
      { expectedVersion: Number.MAX_SAFE_INTEGER },
      { expectedVersion: 4, status: 'packed' },
    ]) {
      expect(orderVersionPreconditionSchema.safeParse(value).success).toBe(false);
    }
  });

  it('exposes the order version publicly and requires it to be a positive whole number', () => {
    expect(toPublicOrder(record).version).toBe(3);
    expect(publicOrderSchema.safeParse({ ...toPublicOrder(record), version: 0 }).success).toBe(
      false
    );
    const { version: _omitted, ...withoutVersion } = toPublicOrder(record);
    expect(publicOrderSchema.safeParse(withoutVersion).success).toBe(false);
  });
});

describe('restock return input', () => {
  const line = { orderItemId: ID('6'), quantity: 2 };

  it('accepts one to many distinct lines with whole positive quantities', () => {
    expect(restockReturnInputSchema.safeParse({ lines: [line] }).success).toBe(true);
    expect(
      restockReturnInputSchema.safeParse({ lines: [line, { orderItemId: ID('7'), quantity: 1 }] })
        .success
    ).toBe(true);
  });

  it('refuses no lines, a repeated line, bad quantities, bad ids and extra fields', () => {
    const invalid = [
      { lines: [] },
      {},
      { lines: [line, line] },
      { lines: [line, { ...line, orderItemId: line.orderItemId.toUpperCase() }] },
      { lines: [{ ...line, quantity: 0 }] },
      { lines: [{ ...line, quantity: -1 }] },
      { lines: [{ ...line, quantity: 1.5 }] },
      { lines: [{ ...line, quantity: '2' }] },
      { lines: [{ ...line, orderItemId: 'not-a-uuid' }] },
      { lines: [{ ...line, inspected: false }] },
      { lines: [line], status: 'closed' },
    ];
    for (const value of invalid) {
      expect(restockReturnInputSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('fulfilment method and shipping address', () => {
  const parse = (value: unknown) => createManualOrderInputSchema.safeParse(value);
  const { shippingAddress: _address, ...withoutAddress } = input;

  /** The message the schema reports against the shipping address field, or undefined when it accepts. */
  function addressMessage(value: unknown) {
    const result = parse(value);
    return result.success
      ? undefined
      : result.error.issues.find((issue) => issue.path.join('.') === 'shippingAddress')?.message;
  }

  it('lists the four approved methods and rejects any other', () => {
    expect([...FULFILMENT_METHODS]).toEqual(['courier', 'local_delivery', 'pickup', 'counter']);
    expect(fulfilmentMethodSchema.safeParse('drone').success).toBe(false);
    expect(parse({ ...input, fulfilmentMethod: 'drone' }).success).toBe(false);
    expect(parse({ ...input, fulfilmentMethod: 'COURIER' }).success).toBe(false);
  });

  it('keeps a request made before methods existed valid and means courier', () => {
    const parsed = createManualOrderInputSchema.parse(input);
    expect(parsed.fulfilmentMethod).toBeUndefined();
    expect(resolveFulfilmentMethod(parsed)).toBe('courier');
    expect(addressMessage(withoutAddress)).toBe(FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED);
  });

  it.each(['courier', 'local_delivery'] as const)('%s needs an address', (fulfilmentMethod) => {
    expect(fulfilmentMethodNeedsAddress(fulfilmentMethod)).toBe(true);
    expect(parse({ ...input, fulfilmentMethod }).success).toBe(true);
    expect(addressMessage({ ...withoutAddress, fulfilmentMethod })).toBe(
      FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED
    );
  });

  it.each(['pickup', 'counter'] as const)('%s takes no address', (fulfilmentMethod) => {
    expect(fulfilmentMethodNeedsAddress(fulfilmentMethod)).toBe(false);
    const parsed = createManualOrderInputSchema.parse({ ...withoutAddress, fulfilmentMethod });
    expect(parsed.shippingAddress).toBeUndefined();
    expect(addressMessage({ ...input, fulfilmentMethod })).toBe(
      FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED
    );
  });

  it('still validates an address that a method needs', () => {
    const badPin = { ...address, postalCode: '12' };
    expect(
      parse({ ...input, fulfilmentMethod: 'local_delivery', shippingAddress: badPin }).success
    ).toBe(false);
  });

  it('keeps the canonical form of a courier request unchanged, so an old idempotency key still replays', () => {
    // The form a request had before methods existed: sorted keys, defaults filled, no method.
    const legacyForm =
      '{"customerId":"11111111-1111-4111-8111-111111111111",' +
      '"lines":[{"discountMinor":0,"quantity":2,"variantId":"22222222-2222-4222-8222-222222222222"}],' +
      '"shippingAddress":{"city":"Bengaluru","country":"IN","line1":"1 Example Road","phone":"+12025550123","postalCode":"560001","recipientName":"Test Recipient","state":"Karnataka"},' +
      '"shippingMinor":0}';
    expect(canonicalizeCreateOrderInput(input)).toBe(legacyForm);
    expect(canonicalizeCreateOrderInput({ ...input, fulfilmentMethod: 'courier' })).toBe(
      legacyForm
    );
  });

  it('canonicalises every other method differently, so a reused key with a changed method conflicts', () => {
    const forms = new Set([
      canonicalizeCreateOrderInput(input),
      canonicalizeCreateOrderInput({ ...input, fulfilmentMethod: 'local_delivery' }),
      canonicalizeCreateOrderInput({ ...withoutAddress, fulfilmentMethod: 'pickup' }),
      canonicalizeCreateOrderInput({ ...withoutAddress, fulfilmentMethod: 'counter' }),
    ]);
    expect(forms.size).toBe(4);
  });

  it('returns the method and a null address for an address-free order, and no extra address fields', () => {
    const { shippingAddress: _stored, ...rest } = record;
    const pickup = toPublicOrder({
      ...rest,
      fulfilmentMethod: 'pickup',
      shippingAddress: null,
    } as OrderRecord);
    expect(pickup.fulfilmentMethod).toBe('pickup');
    expect(pickup.shippingAddress).toBeNull();
    expect(toPublicOrder(record)).toMatchObject({
      fulfilmentMethod: 'courier',
      shippingAddress: address,
    });
    expect(orderRecordSchema.safeParse({ ...record, fulfilmentMethod: 'drone' }).success).toBe(
      false
    );
  });
});
