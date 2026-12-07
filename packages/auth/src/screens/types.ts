import type { SIGN_IN_STEPS } from './constants';

/** The step of the sign-in page that is showing. */
export type SignInStep = (typeof SIGN_IN_STEPS)[number];
