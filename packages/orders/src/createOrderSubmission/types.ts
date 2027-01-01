import type { CreateOrderOutcome } from '@repo/api-client';
import type { OrderWorkspaceScope } from '../types';

export type SubmissionScope = OrderWorkspaceScope & {
  sessionId: string;
  customerId: string;
  selectionId: string;
  openId: string;
  writeAccess: boolean;
};

// Last-moment authority for one dispatch. `isCurrent` is evaluated synchronously immediately before the
// request leaves; an abort of `signal` afterwards leaves the outcome unknown, never "not created".
export type DispatchGuard = Readonly<{
  signal: AbortSignal;
  isCurrent: () => boolean;
}>;

export type SubmissionState =
  | {
      status:
        | 'reconciliationRequired'
        | 'closed'
        | 'completed'
        | 'ready'
        | 'invalid'
        | 'keyUnavailable'
        | 'submitting'
        | 'uncertain';
    }
  | { status: 'rejected'; httpStatus: number }
  | { status: 'created'; outcome: CreateOrderOutcome };

// Opaque IDs that survive a closed visit: no payloads, keys or customer data.
export type SubmissionRegistry = {
  // Customer context to every opening that left it an unverified attempt.
  unresolved: Map<string, Set<string>>;
  // Opening to the one customer context whose attempt it left unverified.
  unresolvedOpenings: Map<string, string>;
  completed: Set<string>;
};
