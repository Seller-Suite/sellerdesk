import type { FLOW_PHASE } from './constants';

export type FlowPhase = (typeof FLOW_PHASE)[keyof typeof FLOW_PHASE];

/** A resend wait the server asked for, bound to the address it applies to. */
export type ResendLock = { email: string; seconds: number; id: number };

/** The input a screen-reader or keyboard user is moved to after a step changes or a field check fails. */
export type FocusTarget = 'address' | 'code';

/** A message for the seller; a message tied to a field is shown with that field, any other stands alone as an alert. */
export type FlowError = { message: string; field?: FocusTarget };
