import type { ApiClient, CreateProductOutcome } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

export type SubmissionContext = {
  client: ApiClient;
  sessionId: string;
  userId: string;
  workspaceId: string;
  openId: string;
  permissions: readonly Permission[];
  active: boolean;
  writeEnabled: boolean;
};

export type SubmissionResult =
  | { status: 'confirmed'; outcome: CreateProductOutcome }
  | {
      status:
        | 'inactive'
        | 'busy'
        | 'invalid'
        | 'invalidKey'
        | 'denied'
        | 'skuConflict'
        | 'rejected'
        | 'ambiguous'
        | 'reconcile'
        | 'completed';
    };

export type SubmissionScope = {
  identity: string;
  client: ApiClient;
  workspaceId: string;
  openId: string;
  token: symbol;
  state: 'ready' | 'denied' | 'completed';
  attempt?: { key: string; payload: string };
};
