import { MAX_ERROR_CAUSE_DEPTH, SAFE_ERROR_CATEGORIES } from './constants';

/** Reads only allowlisted error codes from the error and a bounded cause chain. */
export function getErrorDiagnostic(error: unknown) {
  let cause = error;
  for (
    let depth = 0;
    depth < MAX_ERROR_CAUSE_DEPTH && cause && typeof cause === 'object';
    depth += 1
  ) {
    if ('code' in cause && typeof cause.code === 'string') {
      const category = SAFE_ERROR_CATEGORIES.get(cause.code);
      if (category) {
        return { category, code: cause.code };
      }
    }
    cause = 'cause' in cause ? cause.cause : undefined;
  }
  return { category: 'unexpected' };
}
