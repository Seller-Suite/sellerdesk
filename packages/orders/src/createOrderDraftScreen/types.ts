import type { CurrencyCode } from '@repo/contracts';
import type { ApiClient } from '@repo/api-client';
import type { DraftScope } from '../createOrderDraftComposition/types';
import type { createOrderSubmission } from '../createOrderSubmission';

export type ScreenScope = Omit<DraftScope, 'customerId' | 'selectionId'>;

// Render eligibility only. The host must separately refresh proof before each dispatch.
// Retain the coordinator above the editor across visits, including logout and reopen.
export type OrderWriteCapability = {
  orderWritesEnabled: true;
  memberId: string;
  scope: Readonly<ScreenScope>;
  client: ApiClient;
  coordinator: ReturnType<typeof createOrderSubmission>;
  registeredRecovery?: boolean;
};

// Structural view of the fresh server result. The adapter must keep object identity intact.
type OrderProof = Readonly<{
  memberId: string;
  workspaceId: string;
  currency: CurrencyCode | null;
  permissions: ScreenScope['permissions'];
  canCreateOrder: boolean;
}>;

// The host adapter must refresh the authenticated read for this signal. No order data is disclosed.
export type VerifyOrderWrite = (
  request: Readonly<{
    action: 'submit' | 'retry';
    signal: AbortSignal;
    client: ApiClient;
    scope: Readonly<ScreenScope>;
    memberId: string;
  }>
) => Promise<Readonly<{
  signal: AbortSignal;
  client: ApiClient;
  proof: OrderProof;
  isCurrent(proof: OrderProof): boolean;
}> | null>;
