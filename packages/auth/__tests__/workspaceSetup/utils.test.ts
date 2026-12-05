import {
  COUNTRY_OPTIONS,
  buildSetupDefaultValues,
  CURRENCY_OPTIONS,
  filterOptions,
  hasAdditionalFieldError,
  getDefaultActiveIndex,
  getDefaultCurrencyForCountry,
  hasExactOption,
  listFieldErrors,
  moveActiveIndex,
  scrollNodeIntoView,
  toFlagEmoji,
  toLabelOptions,
} from '../../src/workspaceSetup/utils';

describe('toFlagEmoji', () => {
  it('turns a country code into its flag', () => {
    expect(toFlagEmoji('IN')).toBe('🇮🇳');
    expect(toFlagEmoji('us')).toBe('🇺🇸');
  });
});

describe('option lists', () => {
  it('lists every country with its flag and every currency with its code and name', () => {
    expect(COUNTRY_OPTIONS).toHaveLength(249);
    expect(COUNTRY_OPTIONS.find((option) => option.value === 'IN')).toEqual({
      value: 'IN',
      label: 'India',
      leading: '🇮🇳',
    });
    expect(CURRENCY_OPTIONS.find((option) => option.value === 'INR')).toEqual({
      value: 'INR',
      label: 'INR — Indian Rupee',
    });
  });

  it('wraps plain labels as options whose value is the label', () => {
    expect(toLabelOptions(['Footwear'])).toEqual([{ value: 'Footwear', label: 'Footwear' }]);
  });
});

describe('filterOptions', () => {
  const options = toLabelOptions(['Footwear', 'Food & Beverage', 'Services']);

  it('returns everything for a blank query', () => {
    expect(filterOptions(options, '  ')).toHaveLength(3);
  });

  it('matches labels ignoring case', () => {
    expect(filterOptions(options, 'FOO').map((option) => option.label)).toEqual([
      'Footwear',
      'Food & Beverage',
    ]);
  });

  it('matches a currency by its exact code', () => {
    expect(filterOptions(CURRENCY_OPTIONS, 'inr').map((option) => option.value)).toContain('INR');
  });

  it('returns nothing when no option matches', () => {
    expect(filterOptions(options, 'zzz')).toEqual([]);
  });
});

describe('hasExactOption', () => {
  const options = toLabelOptions(['Footwear']);

  it('detects an existing label ignoring case and spaces', () => {
    expect(hasExactOption(options, ' footwear ')).toBe(true);
    expect(hasExactOption(options, 'Foot')).toBe(false);
  });
});

describe('server field errors', () => {
  it('opens the optional section only for an error on one of its fields', () => {
    expect(hasAdditionalFieldError({ message: 'x', fields: { taxId: 'Too long' } })).toBe(true);
    expect(hasAdditionalFieldError({ message: 'x', fields: { name: 'Required' } })).toBe(false);
    expect(hasAdditionalFieldError({ message: 'x' })).toBe(false);
  });

  it('lists the fields that carry a message', () => {
    expect(listFieldErrors({ message: 'x', fields: { name: 'Required', taxId: 'Bad' } })).toEqual([
      ['name', 'Required'],
      ['taxId', 'Bad'],
    ]);
    expect(listFieldErrors({ message: 'x' })).toEqual([]);
  });
});

describe('getDefaultActiveIndex', () => {
  const matches = toLabelOptions(['Footwear', 'Food & Beverage']);

  it('starts on the custom row when one is offered', () => {
    expect(getDefaultActiveIndex(matches, 'Foo', true)).toBe(0);
  });

  it('prefers an exact label match, ignoring case', () => {
    expect(getDefaultActiveIndex(matches, 'food & beverage', false)).toBe(1);
  });

  it('falls back to the first row, including for an empty list', () => {
    expect(getDefaultActiveIndex(matches, 'Foo', false)).toBe(0);
    expect(getDefaultActiveIndex([], 'zzz', false)).toBe(0);
  });
});

describe('moveActiveIndex', () => {
  it('moves one row and wraps at both ends', () => {
    expect(moveActiveIndex(0, 1, 3)).toBe(1);
    expect(moveActiveIndex(2, 1, 3)).toBe(0);
    expect(moveActiveIndex(0, -1, 3)).toBe(2);
  });

  it('stays at zero for an empty list', () => {
    expect(moveActiveIndex(0, 1, 0)).toBe(0);
    expect(moveActiveIndex(0, -1, 0)).toBe(0);
  });
});

describe('getDefaultCurrencyForCountry', () => {
  it('maps a known country to its usual currency', () => {
    expect(getDefaultCurrencyForCountry('US')).toBe('USD');
    expect(getDefaultCurrencyForCountry('IN')).toBe('INR');
    expect(getDefaultCurrencyForCountry('DE')).toBe('EUR');
  });

  it.each(['ZZ', '', 'constructor', 'us'])('returns nothing for %j', (code) => {
    expect(getDefaultCurrencyForCountry(code)).toBeUndefined();
  });
});

describe('buildSetupDefaultValues', () => {
  it('starts on India and rupees without an initial country', () => {
    expect(buildSetupDefaultValues()).toMatchObject({ country: 'IN', currency: 'INR' });
  });

  it('starts on a known initial country with its currency', () => {
    expect(buildSetupDefaultValues('GB')).toMatchObject({ country: 'GB', currency: 'GBP' });
  });

  it('ignores an unknown initial country', () => {
    expect(buildSetupDefaultValues('ZZ')).toMatchObject({ country: 'IN', currency: 'INR' });
  });
});

describe('scrollNodeIntoView', () => {
  it('asks a web element to scroll into view', () => {
    const scrollIntoView = jest.fn();
    scrollNodeIntoView({ scrollIntoView });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('does nothing for a native node or a missing one', () => {
    expect(() => scrollNodeIntoView({})).not.toThrow();
    expect(() => scrollNodeIntoView(null)).not.toThrow();
  });
});
