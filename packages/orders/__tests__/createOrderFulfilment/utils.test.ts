import {
  FULFILMENT_METHODS,
  addressSnapshotSchema,
  createManualOrderInputSchema,
  type FulfilmentMethod,
} from '@repo/contracts';

import {
  ADDRESS_ERROR_MESSAGES,
  ADDRESS_FIELDS,
  FULFILMENT_METHOD_LABELS,
  FULFILMENT_METHOD_NOTES,
  FULFILMENT_METHOD_OPTIONS,
  FULFILMENT_STRINGS,
} from '../../src/createOrderFulfilment/constants';
import type {
  AddressDraft,
  FulfilmentDraft,
  FulfilmentScope,
} from '../../src/createOrderFulfilment/types';
import {
  buildFulfilmentScopeKey,
  canEditFulfilmentScope,
  createEmptyAddressDraft,
  createFulfilmentDraft,
  isAddressFieldRequired,
  reconcileFulfilmentDraft,
  selectFulfilmentMethod,
  setFulfilmentAddressField,
  validateFulfilmentDraft,
} from '../../src/createOrderFulfilment/utils';

const SCOPE: FulfilmentScope = {
  userId: 'test-user',
  permissions: ['orders.create'],
  draftSessionKey: 'local-visit-1',
  workspaceId: '0b0e1d44-0d64-4e5a-9f6e-2f0c5a8f3a11',
  customerId: '5f1d2c3b-7a8e-4d90-8b6a-1c2d3e4f5a6b',
};
const OTHER_CUSTOMER_SCOPE: FulfilmentScope = {
  ...SCOPE,
  customerId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
};
const OTHER_WORKSPACE_SCOPE: FulfilmentScope = {
  ...SCOPE,
  workspaceId: '3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99',
};
const VARIANT_ID = '7d6c5b4a-3e2f-4a1b-8c9d-0e1f2a3b4c5d';

/** A complete address typed the way a seller might, with stray spaces; the values are test data only. */
const FILLED_ADDRESS: AddressDraft = {
  recipientName: '  Test Recipient ',
  phone: ' +910000000000 ',
  line1: ' 1 Test Street ',
  line2: '',
  city: ' Testville ',
  state: ' Testshire ',
  postalCode: ' 560001 ',
  country: 'IN',
};

/** Builds a draft for the method with the given address text typed into it, where the method takes one. */
function buildDraft(
  method: FulfilmentMethod,
  address: Partial<AddressDraft> = FILLED_ADDRESS,
  scope: FulfilmentScope = SCOPE
): FulfilmentDraft {
  let draft = createFulfilmentDraft(scope, method);
  for (const [field, value] of Object.entries(address)) {
    draft = setFulfilmentAddressField(draft, scope, field as keyof AddressDraft, value);
  }
  return draft;
}

/** Asserts a validation failed and returns its field errors. */
function failedErrors(draft: FulfilmentDraft, scope: FulfilmentScope = SCOPE) {
  const result = validateFulfilmentDraft(draft, scope);
  if (result.ok) {
    throw new Error('Expected the draft to be invalid.');
  }
  return result.errors;
}

describe('fulfilment methods', () => {
  it('offers exactly the four contract values, in order', () => {
    expect(FULFILMENT_METHOD_OPTIONS).toEqual(['courier', 'local_delivery', 'pickup', 'counter']);
    expect(FULFILMENT_METHOD_OPTIONS).toEqual([...FULFILMENT_METHODS]);
  });

  it('labels and notes every method', () => {
    for (const method of FULFILMENT_METHODS) {
      expect(FULFILMENT_METHOD_LABELS[method]).toBeTruthy();
      expect(FULFILMENT_METHOD_NOTES[method]).toBeTruthy();
    }
  });
});

describe('scope and draft creation', () => {
  it('keys a scope by access, customer, and the form visit', () => {
    const key = buildFulfilmentScopeKey(SCOPE);

    expect(buildFulfilmentScopeKey({ ...SCOPE })).toBe(key);
    expect(buildFulfilmentScopeKey(OTHER_CUSTOMER_SCOPE)).not.toBe(key);
    expect(buildFulfilmentScopeKey(OTHER_WORKSPACE_SCOPE)).not.toBe(key);
    expect(buildFulfilmentScopeKey({ ...SCOPE, customerId: null })).not.toBe(key);
    expect(buildFulfilmentScopeKey({ ...SCOPE, userId: 'other-user' })).not.toBe(key);
    expect(buildFulfilmentScopeKey({ ...SCOPE, permissions: [] })).not.toBe(key);
    expect(buildFulfilmentScopeKey({ ...SCOPE, draftSessionKey: 'next-open' })).not.toBe(key);
    expect(
      buildFulfilmentScopeKey({ ...SCOPE, permissions: ['orders.create', 'orders.read'] })
    ).toBe(buildFulfilmentScopeKey({ ...SCOPE, permissions: ['orders.read', 'orders.create'] }));
  });

  it.each([
    { ...SCOPE, userId: '' },
    { ...SCOPE, workspaceId: '' },
    { ...SCOPE, draftSessionKey: '' },
    { ...SCOPE, permissions: [] },
  ])('refuses a missing editor identity, visit or permission', (scope) => {
    expect(canEditFulfilmentScope(scope)).toBe(false);
    expect(validateFulfilmentDraft(createFulfilmentDraft(scope, 'pickup'), scope)).toMatchObject({
      ok: false,
      formError: FULFILMENT_STRINGS.forbidden,
    });
  });

  it('cannot confuse two scopes whose ids run together', () => {
    expect(buildFulfilmentScopeKey({ ...SCOPE, workspaceId: 'a', customerId: 'bc' })).not.toBe(
      buildFulfilmentScopeKey({ ...SCOPE, workspaceId: 'ab', customerId: 'c' })
    );
  });

  it('starts as courier with every address field empty, country and phone included', () => {
    const draft = createFulfilmentDraft(SCOPE);

    expect(draft).toEqual({
      scopeKey: buildFulfilmentScopeKey(SCOPE),
      method: 'courier',
      address: createEmptyAddressDraft(),
    });
    expect(Object.values(createEmptyAddressDraft()).every((value) => value === '')).toBe(true);
  });

  it('starts pickup and counter drafts with no address at all', () => {
    expect(createFulfilmentDraft(SCOPE, 'pickup').address).toBeNull();
    expect(createFulfilmentDraft(SCOPE, 'counter').address).toBeNull();
    expect(createFulfilmentDraft(SCOPE, 'local_delivery').address).toEqual(
      createEmptyAddressDraft()
    );
  });

  it('marks every address field required except line 2, as the shared schema does', () => {
    const optional = ADDRESS_FIELDS.filter(({ name }) => !isAddressFieldRequired(name)).map(
      ({ name }) => name
    );

    expect(optional).toEqual(['line2']);
    expect(ADDRESS_FIELDS.map(({ name }) => name).sort()).toEqual(
      Object.keys(addressSnapshotSchema.shape).sort()
    );
  });
});

describe('validateFulfilmentDraft', () => {
  it.each(['courier', 'local_delivery'] as const)(
    'projects a valid %s draft with the address the shared schema parsed',
    (method) => {
      const result = validateFulfilmentDraft(buildDraft(method), SCOPE);

      expect(result).toEqual({
        ok: true,
        value: {
          fulfilmentMethod: method,
          shippingAddress: {
            recipientName: 'Test Recipient',
            phone: '+910000000000',
            line1: '1 Test Street',
            city: 'Testville',
            state: 'Testshire',
            postalCode: '560001',
            country: 'IN',
          },
        },
      });
    }
  );

  it('keeps line 2 only when something is typed in it', () => {
    const withLine2 = validateFulfilmentDraft(
      buildDraft('courier', { ...FILLED_ADDRESS, line2: ' Floor 2 ' }),
      SCOPE
    );
    const blankLine2 = validateFulfilmentDraft(
      buildDraft('courier', { ...FILLED_ADDRESS, line2: '   ' }),
      SCOPE
    );

    expect(withLine2.ok && withLine2.value.shippingAddress?.line2).toBe('Floor 2');
    expect(blankLine2.ok && 'line2' in (blankLine2.value.shippingAddress ?? {})).toBe(false);
  });

  it.each(['pickup', 'counter'] as const)(
    'projects %s with the method alone and no shipping address key',
    (method) => {
      const result = validateFulfilmentDraft(createFulfilmentDraft(SCOPE, method), SCOPE);

      expect(result).toEqual({ ok: true, value: { fulfilmentMethod: method } });
      expect(result.ok && 'shippingAddress' in result.value).toBe(false);
    }
  );

  it.each(FULFILMENT_METHODS)('is accepted by the shared create schema for %s', (method) => {
    const result = validateFulfilmentDraft(buildDraft(method), SCOPE);
    if (!result.ok) {
      throw new Error('Expected a valid draft.');
    }

    const parsed = createManualOrderInputSchema.safeParse({
      customerId: SCOPE.customerId,
      lines: [{ variantId: VARIANT_ID, quantity: 1 }],
      ...result.value,
    });

    expect(parsed.success).toBe(true);
  });

  it('never projects an address for a method that takes none, even through the shared schema', () => {
    const picked = selectFulfilmentMethod(buildDraft('courier'), SCOPE, 'pickup');
    const result = validateFulfilmentDraft(picked, SCOPE);
    if (!result.ok) {
      throw new Error('Expected a valid draft.');
    }

    expect(
      createManualOrderInputSchema.safeParse({
        customerId: SCOPE.customerId,
        lines: [{ variantId: VARIANT_ID, quantity: 1 }],
        ...result.value,
        shippingAddress: undefined,
      }).success
    ).toBe(true);
    expect(result.value).toEqual({ fulfilmentMethod: 'pickup' });
  });

  it.each(['courier', 'local_delivery'] as const)(
    'asks for every required field of an empty %s draft and invents none',
    (method) => {
      const errors = failedErrors(createFulfilmentDraft(SCOPE, method));

      expect(Object.keys(errors).sort()).toEqual(
        ['city', 'country', 'line1', 'phone', 'postalCode', 'recipientName', 'state'].sort()
      );
      expect(errors.recipientName).toBe(ADDRESS_ERROR_MESSAGES.required('Recipient name'));
      expect(errors.line2).toBeUndefined();
    }
  );

  it('treats a field of spaces as missing', () => {
    const errors = failedErrors(buildDraft('courier', { ...FILLED_ADDRESS, city: '   ' }));

    expect(errors).toEqual({ city: ADDRESS_ERROR_MESSAGES.required('City') });
  });

  it('rejects a phone that is not international E.164', () => {
    expect(failedErrors(buildDraft('courier', { ...FILLED_ADDRESS, phone: '9876543210' }))).toEqual(
      { phone: ADDRESS_ERROR_MESSAGES.phone }
    );
  });

  it('rejects a country that is not two capital letters', () => {
    expect(failedErrors(buildDraft('courier', { ...FILLED_ADDRESS, country: 'IND' }))).toEqual({
      country: ADDRESS_ERROR_MESSAGES.country,
    });
  });

  it('asks for a six-digit PIN on an Indian address and shows it beside other errors', () => {
    const errors = failedErrors(
      buildDraft('courier', { ...FILLED_ADDRESS, postalCode: '56', city: '' })
    );

    expect(errors).toEqual({
      postalCode: ADDRESS_ERROR_MESSAGES.indiaPostalCode,
      city: ADDRESS_ERROR_MESSAGES.required('City'),
    });
  });

  it("accepts another country's postal code format", () => {
    const result = validateFulfilmentDraft(
      buildDraft('courier', { ...FILLED_ADDRESS, country: 'gb', postalCode: 'SW1A 1AA' }),
      SCOPE
    );

    expect(result.ok && result.value.shippingAddress?.country).toBe('GB');
  });

  it('names the limit when a field is too long', () => {
    const errors = failedErrors(
      buildDraft('courier', { ...FILLED_ADDRESS, recipientName: 'N'.repeat(121) })
    );

    expect(errors).toEqual({
      recipientName: ADDRESS_ERROR_MESSAGES.tooLong('Recipient name', 120),
    });
  });

  it('names the postal limit before the PIN rule when the code is far too long', () => {
    const errors = failedErrors(
      buildDraft('courier', { ...FILLED_ADDRESS, postalCode: '5'.repeat(13) })
    );

    expect(errors.postalCode).toBe(ADDRESS_ERROR_MESSAGES.tooLong('PIN or postal code', 12));
  });

  it('refuses a draft from another customer instead of projecting it', () => {
    const draft = buildDraft('courier');

    expect(validateFulfilmentDraft(draft, OTHER_CUSTOMER_SCOPE)).toEqual({
      ok: false,
      errors: {},
      formError: FULFILMENT_STRINGS.staleScope,
    });
    expect(validateFulfilmentDraft(draft, OTHER_WORKSPACE_SCOPE).ok).toBe(false);
  });

  it('refuses a stale pickup draft as well', () => {
    expect(
      validateFulfilmentDraft(createFulfilmentDraft(SCOPE, 'pickup'), OTHER_CUSTOMER_SCOPE).ok
    ).toBe(false);
  });
});

describe('selectFulfilmentMethod', () => {
  it('keeps the typed address when moving between courier and local delivery', () => {
    const courier = buildDraft('courier');
    const local = selectFulfilmentMethod(courier, SCOPE, 'local_delivery');

    expect(local.method).toBe('local_delivery');
    expect(local.address).toEqual(courier.address);
  });

  it.each(['pickup', 'counter'] as const)('discards the address when moving to %s', (method) => {
    const next = selectFulfilmentMethod(buildDraft('courier'), SCOPE, method);

    expect(next).toEqual({
      scopeKey: buildFulfilmentScopeKey(SCOPE),
      method,
      address: null,
    });
  });

  it('starts empty when moving back to an address method, never restoring the old address', () => {
    const picked = selectFulfilmentMethod(buildDraft('courier'), SCOPE, 'pickup');
    const back = selectFulfilmentMethod(picked, SCOPE, 'courier');

    expect(back.address).toEqual(createEmptyAddressDraft());
    expect(JSON.stringify(back)).not.toContain('Test Street');
  });

  it('moves between pickup and counter without gaining an address', () => {
    const next = selectFulfilmentMethod(createFulfilmentDraft(SCOPE, 'pickup'), SCOPE, 'counter');

    expect(next.method).toBe('counter');
    expect(next.address).toBeNull();
  });

  it('returns the same draft when the method does not change', () => {
    const draft = buildDraft('courier');

    expect(selectFulfilmentMethod(draft, SCOPE, 'courier')).toBe(draft);
  });

  it('starts from a clean draft when the one given belongs to another customer', () => {
    const next = selectFulfilmentMethod(
      buildDraft('courier'),
      OTHER_CUSTOMER_SCOPE,
      'local_delivery'
    );

    expect(next.scopeKey).toBe(buildFulfilmentScopeKey(OTHER_CUSTOMER_SCOPE));
    expect(next.address).toEqual(createEmptyAddressDraft());
  });
});

describe('setFulfilmentAddressField', () => {
  it('sets one field and leaves the rest, without changing the draft it was given', () => {
    const draft = createFulfilmentDraft(SCOPE);
    const next = setFulfilmentAddressField(draft, SCOPE, 'city', 'Testville');

    expect(next.address?.city).toBe('Testville');
    expect(next.address?.line1).toBe('');
    expect(draft.address?.city).toBe('');
  });

  it('writes the country in capitals', () => {
    expect(
      setFulfilmentAddressField(createFulfilmentDraft(SCOPE), SCOPE, 'country', 'in').address
        ?.country
    ).toBe('IN');
  });

  it.each(['pickup', 'counter'] as const)('cannot put an address on %s', (method) => {
    const draft = createFulfilmentDraft(SCOPE, method);

    expect(setFulfilmentAddressField(draft, SCOPE, 'line1', '1 Test Street')).toBe(draft);
  });

  it('discards the edit itself when it comes from another customer', () => {
    const next = setFulfilmentAddressField(
      buildDraft('courier'),
      OTHER_CUSTOMER_SCOPE,
      'city',
      'Elsewhere'
    );

    expect(next.scopeKey).toBe(buildFulfilmentScopeKey(OTHER_CUSTOMER_SCOPE));
    expect(next.address).toEqual(createEmptyAddressDraft());
  });
});

describe('reconcileFulfilmentDraft', () => {
  it('returns the very same draft inside its scope', () => {
    const draft = buildDraft('courier');

    expect(reconcileFulfilmentDraft(draft, SCOPE)).toBe(draft);
  });

  it.each([
    ['customer', OTHER_CUSTOMER_SCOPE],
    ['workspace', OTHER_WORKSPACE_SCOPE],
    ['missing customer', { ...SCOPE, customerId: null }],
    ['user', { ...SCOPE, userId: 'other-user' }],
    ['permissions', { ...SCOPE, permissions: [] }],
    ['form visit', { ...SCOPE, draftSessionKey: 'next-open' }],
  ])('keeps the method but no address text after a %s change', (_name, scope) => {
    const next = reconcileFulfilmentDraft(buildDraft('local_delivery'), scope);

    expect(next).toEqual(createFulfilmentDraft(scope, 'local_delivery'));
    expect(JSON.stringify(next)).not.toContain('Test Street');
  });

  it('refuses projection and edits without order-create permission, even on pickup', () => {
    const scope: FulfilmentScope = { ...SCOPE, permissions: [] };
    const draft = createFulfilmentDraft(scope, 'pickup');
    expect(validateFulfilmentDraft(draft, scope)).toEqual({
      ok: false,
      errors: {},
      formError: FULFILMENT_STRINGS.forbidden,
    });
    expect(selectFulfilmentMethod(draft, scope, 'courier')).toBe(draft);
    const delivery = createFulfilmentDraft(scope);
    expect(setFulfilmentAddressField(delivery, scope, 'line1', 'Private')).toBe(delivery);
  });

  it('keeps a no-address method with no address', () => {
    expect(
      reconcileFulfilmentDraft(createFulfilmentDraft(SCOPE, 'counter'), OTHER_CUSTOMER_SCOPE)
    ).toEqual(createFulfilmentDraft(OTHER_CUSTOMER_SCOPE, 'counter'));
  });
});
