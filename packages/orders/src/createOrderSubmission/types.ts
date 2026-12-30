import type { CreateOrderOutcome } from '@repo/api-client';
import type { OrderWorkspaceScope } from '../types';

export type SubmissionScope = OrderWorkspaceScope & {
  sessionId: string;
  customerId: string;
  selectionId: string;
  openId: string;
  writeAccess: boolean;
};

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
