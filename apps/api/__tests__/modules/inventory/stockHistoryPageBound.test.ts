import { PgDialect } from 'drizzle-orm/pg-core';

import { stockHistoryPageBound } from '../../../src/modules/inventory/readStockHistory';

it('renders the actual reader lexicographic bound with bound timestamp and UUID parameters', () => {
  const anchor = {
    id: 'f0000000-0000-4000-8000-000000000001',
    createdAt: new Date('2026-01-01T00:00:00.123Z'),
  };
  const { sql, params } = new PgDialect().sqlToQuery(stockHistoryPageBound(anchor));
  expect(sql).toEqual(
    '("stock_movements"."created_at", "stock_movements"."id") < ($1::timestamptz, $2::uuid)'
  );
  expect(params).toEqual([anchor.createdAt.toISOString(), anchor.id]);
  expect(sql).not.toContain(anchor.id);
  expect(sql).not.toContain(anchor.createdAt.toISOString());
});
