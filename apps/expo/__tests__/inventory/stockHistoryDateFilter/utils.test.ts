import {
  isWithinStockHistoryWindow,
  parseStockHistoryDates,
} from '@/inventory/stockHistoryDateFilter';

describe('parseStockHistoryDates', () => {
  it('sends nothing for an empty draft', () => {
    expect(parseStockHistoryDates({ fromDate: ' ', toDate: '' })).toEqual({
      valid: true,
      window: {},
    });
  });

  it('maps inclusive UTC days to an inclusive start and exclusive next-day end', () => {
    expect(parseStockHistoryDates({ fromDate: '2026-12-01', toDate: '2026-12-31' })).toEqual({
      valid: true,
      window: { from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' },
    });
    expect(parseStockHistoryDates({ fromDate: '2026-12-05', toDate: '2026-12-05' })).toEqual({
      valid: true,
      window: { from: '2026-12-05T00:00:00.000Z', to: '2026-12-06T00:00:00.000Z' },
    });
  });

  it('accepts one open end and leap days only in leap years', () => {
    expect(parseStockHistoryDates({ fromDate: '2026-12-01', toDate: '' })).toEqual({
      valid: true,
      window: { from: '2026-12-01T00:00:00.000Z' },
    });
    expect(parseStockHistoryDates({ fromDate: '', toDate: '2028-02-29' })).toEqual({
      valid: true,
      window: { to: '2028-03-01T00:00:00.000Z' },
    });
    expect(parseStockHistoryDates({ fromDate: '2027-02-29', toDate: '' }).valid).toBe(false);
  });

  it.each([
    '2026-13-01',
    '2026-02-30',
    '26-12-01',
    '2026/12/01',
    '0000-01-01',
    'yesterday',
    '2026-1-1',
  ])('refuses %s without producing a window', (bad) => {
    expect(parseStockHistoryDates({ fromDate: bad, toDate: '' })).toMatchObject({ valid: false });
    expect(parseStockHistoryDates({ fromDate: '', toDate: bad })).toMatchObject({ valid: false });
  });

  it('refuses a start after the end but allows the same day', () => {
    expect(parseStockHistoryDates({ fromDate: '2026-12-02', toDate: '2026-12-01' })).toEqual({
      valid: false,
      message: 'The from date must not be after the to date.',
    });
    expect(parseStockHistoryDates({ fromDate: '2026-12-01', toDate: '2026-12-01' }).valid).toBe(
      true
    );
  });
});

describe('isWithinStockHistoryWindow', () => {
  const window = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' };

  it('includes the start instant and excludes the end instant', () => {
    expect(isWithinStockHistoryWindow('2026-12-01T00:00:00.000Z', window)).toBe(true);
    expect(isWithinStockHistoryWindow('2026-12-01T23:59:59.999Z', window)).toBe(true);
    expect(isWithinStockHistoryWindow('2026-11-30T23:59:59.999Z', window)).toBe(false);
    expect(isWithinStockHistoryWindow('2026-12-02T00:00:00.000Z', window)).toBe(false);
  });

  it('treats a missing end as open and an unparseable instant as outside', () => {
    expect(isWithinStockHistoryWindow('2030-01-01T00:00:00.000Z', {})).toBe(true);
    expect(isWithinStockHistoryWindow('not a time', {})).toBe(false);
  });
});
