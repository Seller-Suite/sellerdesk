/** Reads the Postgres error code from a thrown error, looking through Drizzle's wrapper error. */
export function getPgErrorCode(error: unknown) {
  const direct = (error as { code?: unknown } | null)?.code;
  const wrapped = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  const code = typeof direct === 'string' && direct.length === 5 ? direct : wrapped;
  return typeof code === 'string' ? code : undefined;
}

/** Awaits a promise that must reject and returns the Postgres error code it carried. */
export async function rejectedPgCode(promise: PromiseLike<unknown>) {
  try {
    await promise;
  } catch (error) {
    return getPgErrorCode(error);
  }
  throw new Error('expected the statement to be rejected');
}

export const PG_ERROR_CODES = {
  UNIQUE_VIOLATION: '23505',
  NOT_NULL_VIOLATION: '23502',
  CHECK_VIOLATION: '23514',
  FOREIGN_KEY_VIOLATION: '23503',
  RESTRICT_VIOLATION: '23001',
} as const;
