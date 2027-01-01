import { useApiClient, type LedgerEntryBody, type RecordedLedgerEntry } from '@repo/api-client';
import { useMutation } from '@tanstack/react-query';

import { runLedgerEntry, type OrderTarget } from '../api/orderRequests';
import type { LedgerEntryKind } from '../types';

import { useOrderMutationGuard, type OrderMutationStart } from './orderScope';
import { useOrderDirectoryOpening } from './ledgerRecovery';
import { isAccessLostError } from '../utils';

/** The submission a ledger entry sends: the entry body and the key chosen for this exact submission. */
export type LedgerEntrySubmission = {
  body: LedgerEntryBody;
  idempotencyKey: string;
};

/**
 * Records a payment or refund. A retry reuses the key of the same submission, so the server returns the
 * first entry instead of a second one. The order is refetched after the server answers.
 */
export function useRecordLedgerEntry(kind: LedgerEntryKind, target: OrderTarget) {
  const client = useApiClient();
  const guard = useOrderMutationGuard(target);
  const opening = useOrderDirectoryOpening();

  return useMutation<RecordedLedgerEntry, unknown, LedgerEntrySubmission, OrderMutationStart>({
    mutationFn: async ({ body, idempotencyKey }) => {
      guard.begin();
      try {
        return await runLedgerEntry(client, target, kind, body, idempotencyKey);
      } catch (error) {
        if (opening && isAccessLostError(error)) opening.reportRefusal(target, error);
        throw error;
      }
    },
    retry: false,
    networkMode: 'always',
    onMutate: () => guard.begin(),
    onSettled: (_data, _error, _variables, start) => guard.finish(start, true),
  });
}
