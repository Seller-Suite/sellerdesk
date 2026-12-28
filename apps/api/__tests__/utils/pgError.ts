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

/** Reads the violated constraint name from a thrown Postgres error, looking through Drizzle's wrapper error. */
export function getPgConstraintName(error: unknown) {
  const direct = (error as { constraint_name?: unknown } | null)?.constraint_name;
  const wrapped = (error as { cause?: { constraint_name?: unknown } } | null)?.cause
    ?.constraint_name;
  const name = typeof direct === 'string' ? direct : wrapped;
  return typeof name === 'string' ? name : undefined;
}

/** Awaits a promise that must reject and returns the SQLSTATE and the violated constraint's name. */
export async function rejectedPg(promise: PromiseLike<unknown>) {
  try {
    await promise;
  } catch (error) {
    return { code: getPgErrorCode(error), constraint: getPgConstraintName(error) };
  }
  throw new Error('expected the statement to be rejected');
}
