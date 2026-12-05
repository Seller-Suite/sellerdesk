import { sql, type SQL } from 'drizzle-orm';

/** Builds a `column in ('a', 'b')` check from fixed enum values; the values are code constants, never user input. */
export function inList(column: string, values: readonly string[]): SQL {
  return sql.raw(`"${column}" in (${values.map((value) => `'${value}'`).join(', ')})`);
}
