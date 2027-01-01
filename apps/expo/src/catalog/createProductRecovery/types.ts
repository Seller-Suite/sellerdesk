import type { ApiClient, CreateProductOutcome } from '@repo/api-client';
import type { OperationRecoveryKind, OperationRecoveryToken } from '@repo/contracts';

import type { SubmissionContext } from '../createProductSubmission/types';

/** The authenticated scope a recovery call is made for; workspace comes from the route, never the body. */
export type ProductRecoveryOpening = Readonly<{
  client: ApiClient;
  userId: string;
  sessionId: string;
  workspaceId: string;
  memberId: string;
  kind: OperationRecoveryKind;
  /** Monotonic host authority; the adapter must recheck it at credentials, dispatch and decode. */
  isCurrent: () => boolean;
}>;
export type ProductRecoveryCall = Readonly<{
  userId: string;
  sessionId: string;
  workspaceId: string;
  memberId: string;
  kind: OperationRecoveryKind;
  isCurrent: () => boolean;
  token: OperationRecoveryToken;
  signal?: AbortSignal;
}>;

/**
 * The typed-SDK seam. Responses are untrusted `unknown` and are parsed here; nothing is inferred from
 * absence. `create` sends the exact serialized body under the registered pair and never a bare key.
 */
export type ProductRecoveryPort = Readonly<{
  prepare: (call: ProductRecoveryCall) => Promise<unknown>;
  status: (call: ProductRecoveryCall) => Promise<unknown>;
  fence: (call: ProductRecoveryCall) => Promise<unknown>;
  create: (call: ProductRecoveryCall & { payload: string }) => Promise<CreateProductOutcome>;
}>;

/** Builds the port for the current authenticated client; null while no typed transport exists, which fails closed. */
export type CreateProductRecoveryPort = (
  opening: ProductRecoveryOpening
) => ProductRecoveryPort | null;

/** The recoverable coordinator also needs the server-verified acting member. */
export type RecoverableContext = SubmissionContext & {
  memberId: string;
  isRecoveryCurrent?: () => boolean;
};

export type RecoverableSubmitResult =
  | { status: 'confirmed'; outcome: CreateProductOutcome }
  | {
      status:
        | 'inactive'
        | 'busy'
        | 'invalid'
        | 'unavailable'
        | 'denied'
        | 'skuConflict'
        | 'rejected'
        | 'ambiguous'
        | 'reconcile'
        | 'completed';
    };

export type RecoverableInspectResult = {
  status: 'clear' | 'pending' | 'unavailable' | 'completed';
};

/** Authoritative recovery outcome. Only `committed` and `discarded` release the device slot. */
export type RecoverableResolveResult =
  | { status: 'committed'; originatingOpen?: true }
  | { status: 'clear' | 'pending' | 'unknown' | 'unavailable' | 'discarded' };
