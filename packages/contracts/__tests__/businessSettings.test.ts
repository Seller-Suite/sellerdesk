import {
  BUSINESS_NAME_MAX_LENGTH,
  BUSINESS_SETTINGS_EDITABLE_FIELDS,
  BUSINESS_SETTINGS_LOCKED_FIELDS,
  businessSettingsAuditMetadataSchema,
  businessSettingsResponseSchema,
  buildBusinessSettingsReadiness,
  updateBusinessSettingsInputSchema,
} from '../src/businessSettings';

const VERSION = '2026-12-30T10:15:30.123Z';
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';

describe('updateBusinessSettingsInputSchema', () => {
  it('accepts one changed field with the version the seller last saw', () => {
    const parsed = updateBusinessSettingsInputSchema.parse({
      expectedVersion: VERSION,
      name: '  Asha Crafts  ',
    });
    expect(parsed).toEqual({ expectedVersion: VERSION, name: 'Asha Crafts' });
  });

  it('keeps an omitted optional field out of the result so it stays unchanged', () => {
    const parsed = updateBusinessSettingsInputSchema.parse({
      expectedVersion: VERSION,
      timezone: 'Asia/Kolkata',
    });
    expect('taxId' in parsed).toBe(false);
  });

  it('clears an optional field when it is blank or null', () => {
    const parsed = updateBusinessSettingsInputSchema.parse({
      expectedVersion: VERSION,
      description: '   ',
      websiteUrl: '',
      taxId: null,
      companyEmail: ' ',
    });
    expect(parsed).toEqual({
      expectedVersion: VERSION,
      description: null,
      websiteUrl: null,
      taxId: null,
      companyEmail: null,
    });
  });

  it('accepts valid optional values and a free-text tax id without a country rule', () => {
    const parsed = updateBusinessSettingsInputSchema.parse({
      expectedVersion: VERSION,
      description: 'Handmade bags',
      websiteUrl: 'https://example.test/shop',
      taxId: 'ANY-FREE-TEXT-1',
      companyEmail: 'hello@example.test',
      category: 'Fashion',
    });
    expect(parsed.taxId).toBe('ANY-FREE-TEXT-1');
    expect(parsed.websiteUrl).toBe('https://example.test/shop');
  });

  it.each([
    ['a missing version', { name: 'Asha' }, 'expectedVersion'],
    ['a malformed version', { expectedVersion: '2026-12-30', name: 'Asha' }, 'expectedVersion'],
    ['a blank name', { expectedVersion: VERSION, name: '  ' }, 'name'],
    [
      'a name over the limit',
      { expectedVersion: VERSION, name: 'a'.repeat(BUSINESS_NAME_MAX_LENGTH + 1) },
      'name',
    ],
    ['a blank category', { expectedVersion: VERSION, category: ' ' }, 'category'],
    ['an unknown timezone', { expectedVersion: VERSION, timezone: 'Mars/Base' }, 'timezone'],
    [
      'a website without a scheme',
      { expectedVersion: VERSION, websiteUrl: 'example.test' },
      'websiteUrl',
    ],
    [
      'an invalid email',
      { expectedVersion: VERSION, companyEmail: 'not-an-email' },
      'companyEmail',
    ],
    ['an overlong tax id', { expectedVersion: VERSION, taxId: 'x'.repeat(51) }, 'taxId'],
  ])('rejects %s', (_label, body, field) => {
    const result = updateBusinessSettingsInputSchema.safeParse(body);
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === field)).toBe(true);
  });

  it('trims a timezone before checking it, so a padded valid name is accepted and stored trimmed', () => {
    const result = updateBusinessSettingsInputSchema.safeParse({
      expectedVersion: VERSION,
      timezone: '  Asia/Dubai\t',
    });
    expect(result.success).toBe(true);
    expect(result.data?.timezone).toBe('Asia/Dubai');
  });

  it('still rejects a blank or padded unknown timezone', () => {
    for (const timezone of ['   ', '', ' Mars/Base ']) {
      const result = updateBusinessSettingsInputSchema.safeParse({
        expectedVersion: VERSION,
        timezone,
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues.some((issue) => issue.path[0] === 'timezone')).toBe(true);
    }
  });

  it('accepts an optional valid member assertion but requires a real editable change', () => {
    const expectedMemberId = '11111111-1111-4111-8111-111111111111';
    expect(
      updateBusinessSettingsInputSchema.parse({
        expectedVersion: VERSION,
        expectedMemberId,
        name: 'Asha',
      })
    ).toMatchObject({ expectedMemberId });
    expect(
      updateBusinessSettingsInputSchema.safeParse({ expectedVersion: VERSION, expectedMemberId })
        .success
    ).toBe(false);
    expect(
      updateBusinessSettingsInputSchema.safeParse({
        expectedVersion: VERSION,
        expectedMemberId: 'invalid',
        name: 'Asha',
      }).success
    ).toBe(false);
  });

  it('rejects a request that changes nothing', () => {
    const result = updateBusinessSettingsInputSchema.safeParse({ expectedVersion: VERSION });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Change at least one field.');
  });

  it.each(['country', 'currency', 'taxRateBps', 'gstin', 'status', 'billingAccountId'])(
    'rejects the locked or unknown key %s',
    (key) => {
      const result = updateBusinessSettingsInputSchema.safeParse({
        expectedVersion: VERSION,
        name: 'Asha',
        [key]: 'IN',
      });
      expect(result.success).toBe(false);
    }
  );

  it('never lists a locked field as editable', () => {
    for (const locked of BUSINESS_SETTINGS_LOCKED_FIELDS) {
      expect(BUSINESS_SETTINGS_EDITABLE_FIELDS).not.toContain(locked);
    }
  });
});

describe('buildBusinessSettingsReadiness', () => {
  it('reports plain facts about the profile', () => {
    expect(
      buildBusinessSettingsReadiness({ currency: 'INR', taxId: 'X1', companyEmail: null })
    ).toEqual({ orderCurrencySupported: true, taxIdProvided: true, companyEmailProvided: false });
  });

  it('reports a currency that orders do not support yet', () => {
    expect(
      buildBusinessSettingsReadiness({ currency: 'USD', taxId: null, companyEmail: 'a@b.test' })
    ).toEqual({ orderCurrencySupported: false, taxIdProvided: false, companyEmailProvided: true });
  });
});

describe('businessSettingsResponseSchema', () => {
  const settings = {
    workspaceId: WORKSPACE_ID,
    name: 'Asha Crafts',
    timezone: 'Asia/Kolkata',
    category: 'Fashion',
    country: 'IN',
    currency: 'INR',
    description: null,
    websiteUrl: null,
    taxId: null,
    companyEmail: null,
    version: VERSION,
    lockedFields: ['country', 'currency'],
    readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: false },
  };

  it('parses a settings response', () => {
    expect(businessSettingsResponseSchema.parse({ settings })).toEqual({ settings });
  });

  it('rejects a response without a version', () => {
    expect(
      businessSettingsResponseSchema.safeParse({ settings: { ...settings, version: undefined } })
        .success
    ).toBe(false);
  });
});

describe('businessSettingsAuditMetadataSchema', () => {
  it('allows only field names and versions', () => {
    const metadata = {
      changedFields: ['taxId'],
      fromVersion: VERSION,
      toVersion: '2026-12-30T10:16:00.000Z',
    };
    expect(businessSettingsAuditMetadataSchema.parse(metadata)).toEqual(metadata);
    expect(
      businessSettingsAuditMetadataSchema.safeParse({ ...metadata, taxId: 'SECRET' }).success
    ).toBe(false);
    expect(
      businessSettingsAuditMetadataSchema.safeParse({ ...metadata, changedFields: [] }).success
    ).toBe(false);
  });
});
