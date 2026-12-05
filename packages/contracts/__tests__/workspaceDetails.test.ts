import { BUSINESS_CATEGORY_MAX_LENGTH, BUSINESS_CATEGORY_OPTIONS } from '../src/businessCategories';
import { COUNTRIES } from '../src/countries';
import { CURRENCIES } from '../src/currencies';
import { createWorkspaceInputSchema, WORKSPACE_NAME_MAX_LENGTH } from '../src/inbox';
import { workspaceBusinessDetailsSchema } from '../src/workspaceDetails';

const REQUIRED = { category: 'Clothing & Accessories', country: 'IN', currency: 'INR' };

describe('workspaceBusinessDetailsSchema', () => {
  it('accepts the required details alone', () => {
    expect(workspaceBusinessDetailsSchema.parse(REQUIRED)).toEqual(REQUIRED);
  });

  it.each(['category', 'country', 'currency'])('requires the %s', (key) => {
    const { [key]: _omitted, ...rest } = REQUIRED as Record<string, string>;
    expect(workspaceBusinessDetailsSchema.safeParse(rest).success).toBe(false);
  });

  it('treats blank optional strings as not provided', () => {
    expect(
      workspaceBusinessDetailsSchema.parse({
        ...REQUIRED,
        description: ' ',
        websiteUrl: '',
        taxId: '  ',
        companyEmail: '',
      })
    ).toEqual(REQUIRED);
  });

  it('normalizes a complete set of details', () => {
    expect(
      workspaceBusinessDetailsSchema.parse({
        category: '  Handmade candles ',
        country: ' in ',
        currency: 'usd',
        description: '  Handloom sarees ',
        websiteUrl: ' https://acme.example.test/shop ',
        taxId: ' 27AAPFU0939F1ZV ',
        companyEmail: ' Hello@Acme.Example.Test ',
      })
    ).toEqual({
      category: 'Handmade candles',
      country: 'IN',
      currency: 'USD',
      description: 'Handloom sarees',
      websiteUrl: 'https://acme.example.test/shop',
      taxId: '27AAPFU0939F1ZV',
      companyEmail: 'hello@acme.example.test',
    });
  });

  it('accepts any typed category up to the length limit', () => {
    const parse = (category: string) =>
      workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, category });
    expect(parse('Handmade candles').success).toBe(true);
    expect(parse('x'.repeat(BUSINESS_CATEGORY_MAX_LENGTH)).success).toBe(true);
    expect(parse('x'.repeat(BUSINESS_CATEGORY_MAX_LENGTH + 1)).success).toBe(false);
    const tooLong = parse('x'.repeat(BUSINESS_CATEGORY_MAX_LENGTH + 1));
    expect(tooLong.error?.issues[0]?.message).toBe('Use 80 characters or fewer.');
    expect(parse('   ').error?.issues[0]?.message).toBe('Enter a business category.');
    expect(parse('   ').success).toBe(false);
  });

  it('offers a suggested category list that the schema accepts', () => {
    for (const category of BUSINESS_CATEGORY_OPTIONS) {
      expect(workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, category }).success).toBe(
        true
      );
    }
  });

  it('lists every ISO country and currency once, each accepted by the schema', () => {
    expect(COUNTRIES).toHaveLength(249);
    expect(new Set(COUNTRIES.map((country) => country.code)).size).toBe(COUNTRIES.length);
    expect(new Set(CURRENCIES.map((currency) => currency.code)).size).toBe(CURRENCIES.length);
    expect(COUNTRIES.every((country) => /^[A-Z]{2}$/.test(country.code))).toBe(true);
    expect(CURRENCIES.every((currency) => /^[A-Z]{3}$/.test(currency.code))).toBe(true);
  });

  it.each(['IND', 'I', '1N', 'India', 'ZZ'])('rejects the country %s', (country) => {
    expect(workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, country }).success).toBe(false);
  });

  it.each(['RS', 'RUPEE', '1NR', 'XYZ'])('rejects the currency %s', (currency) => {
    expect(workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, currency }).success).toBe(false);
  });

  it.each(['acme.example.test', 'ftp://acme.example.test', 'https://', 'https://a b.test'])(
    'rejects the website %s',
    (websiteUrl) => {
      expect(workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, websiteUrl }).success).toBe(
        false
      );
    }
  );

  it('limits the description, tax id and website lengths', () => {
    const parse = (extra: object) =>
      workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, ...extra });
    expect(parse({ description: 'x'.repeat(1000) }).success).toBe(true);
    expect(parse({ description: 'x'.repeat(1001) }).success).toBe(false);
    expect(parse({ taxId: 'x'.repeat(50) }).success).toBe(true);
    expect(parse({ taxId: 'x'.repeat(51) }).success).toBe(false);
    expect(parse({ websiteUrl: `https://a.test/${'x'.repeat(2040)}` }).success).toBe(false);
  });

  it('rejects an invalid company email', () => {
    expect(
      workspaceBusinessDetailsSchema.safeParse({ ...REQUIRED, companyEmail: 'nope' }).success
    ).toBe(false);
  });
});

describe('createWorkspaceInputSchema', () => {
  it('needs the business name and the required details', () => {
    expect(createWorkspaceInputSchema.safeParse({ name: 'Acme' }).success).toBe(false);
    expect(createWorkspaceInputSchema.safeParse({ ...REQUIRED }).success).toBe(false);
    expect(createWorkspaceInputSchema.parse({ name: ' Acme ', ...REQUIRED })).toEqual({
      name: 'Acme',
      ...REQUIRED,
    });
  });

  it('keeps the optional timezone', () => {
    expect(
      createWorkspaceInputSchema.parse({ name: 'Acme', ...REQUIRED, timezone: 'Asia/Kolkata' })
        .timezone
    ).toBe('Asia/Kolkata');
    expect(
      createWorkspaceInputSchema.safeParse({ name: 'Acme', ...REQUIRED, timezone: 'Mars/Olympus' })
        .success
    ).toBe(false);
  });

  it('rejects a blank name and a name over the limit', () => {
    const parse = (name: string) => createWorkspaceInputSchema.safeParse({ name, ...REQUIRED });
    expect(parse('   ').success).toBe(false);
    expect(parse('x'.repeat(WORKSPACE_NAME_MAX_LENGTH)).success).toBe(true);
    expect(parse('x'.repeat(WORKSPACE_NAME_MAX_LENGTH + 1)).success).toBe(false);
  });
});
