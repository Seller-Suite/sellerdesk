import type { createProductSubmission } from '../createProductSubmission/createProductSubmission';

/** The one coordinator that outlives form opens and route remounts. */
export type AddProductOwner = ReturnType<typeof createProductSubmission>;
