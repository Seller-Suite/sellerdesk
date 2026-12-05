import { COUNTRIES } from '../src/countries';
import { COUNTRY_DEFAULT_CURRENCY } from '../src/countryCurrencies';
import { CURRENCIES } from '../src/currencies';

describe('COUNTRY_DEFAULT_CURRENCY', () => {
  it('maps every country, and only countries', () => {
    expect(Object.keys(COUNTRY_DEFAULT_CURRENCY).sort()).toEqual(
      COUNTRIES.map(({ code }) => code).sort()
    );
  });

  it('only uses currencies the API accepts', () => {
    const currencyCodes = new Set<string>(CURRENCIES.map(({ code }) => code));
    for (const currency of Object.values(COUNTRY_DEFAULT_CURRENCY)) {
      expect(currencyCodes.has(currency)).toBe(true);
    }
  });

  it('maps well-known countries to their currencies', () => {
    expect(COUNTRY_DEFAULT_CURRENCY.IN).toBe('INR');
    expect(COUNTRY_DEFAULT_CURRENCY.US).toBe('USD');
    expect(COUNTRY_DEFAULT_CURRENCY.GB).toBe('GBP');
    expect(COUNTRY_DEFAULT_CURRENCY.JP).toBe('JPY');
    expect(COUNTRY_DEFAULT_CURRENCY.DE).toBe('EUR');
  });
});
