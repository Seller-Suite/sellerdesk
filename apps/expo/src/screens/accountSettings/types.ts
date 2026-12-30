import type { FLOW_PHASE } from './constants';

export type FlowPhase = (typeof FLOW_PHASE)[keyof typeof FLOW_PHASE];

/** A resend wait the server asked for, bound to the address it applies to. */
export type ResendLock = { email: string; seconds: number; id: number };
