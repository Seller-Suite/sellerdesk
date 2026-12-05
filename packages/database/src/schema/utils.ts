import { sql, type SQL } from 'drizzle-orm';

/** Builds a `column ~ 'pattern'` check from a fixed code-constant pattern, never user input; a null column passes. */
export function matches(column: string, pattern: RegExp): SQL {
  return sql.raw(`"${column}" ~ '${pattern.source}'`);
}

/** Builds a `column in ('a', 'b')` check from fixed enum values; the values are code constants, never user input. */
export function inList(column: string, values: readonly string[]): SQL {
  return sql.raw(`"${column}" in (${values.map((value) => `'${value}'`).join(', ')})`);
}
