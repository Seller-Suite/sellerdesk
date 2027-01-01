import {
  ApiError,
  readActorBoundReceiptHealth,
  useApiClient,
  type ReceiptHealthReadAttempt,
} from '@repo/api-client';
import type { ReadinessActorSnapshotReader } from '@repo/inbox-readiness';
import { useMemo } from 'react';

import { isAccessRefusal } from './utils';
import { useReceiptHealthClient } from './receiptHealthClientContext';

/**
 * Builds the staged actor-bound readiness reader for the current API client, or null when no transport was provided.
 * The server attests the member and workspace; the user and session are local values the host already checked,
 * so they are echoed back and are not server attestation.
 */
export function useChannelReadinessReader(
  onAccessRefused?: (error: ApiError) => void
): ReadinessActorSnapshotReader | null {
  const client = useApiClient();
  const receiptClient = useReceiptHealthClient();
  return useMemo(() => {
    if (!receiptClient) return null;
    return {
      client,
      // Reads one actor-bound snapshot; a retired read never reaches the screen.
      read: async (expected, signal, isCurrent) => {
        const attempt: ReceiptHealthReadAttempt = { client: receiptClient, ...expected };
        try {
          const snapshot = await readActorBoundReceiptHealth(
            receiptClient,
            attempt,
            () => !signal?.aborted && isCurrent(),
            { signal }
          );
          return {
            actor: {
              workspaceId: snapshot.health.workspaceId,
              memberId: snapshot.memberId,
              userId: expected.userId,
              sessionId: expected.sessionId,
            },
            health: snapshot.health,
          };
        } catch (error) {
          // The outer visit may still be mounted across a readiness outage. Relay only the
          // actual refusal status to its captured identity sink, not any retired body.
          if (error instanceof ApiError && isAccessRefusal(error)) onAccessRefused?.(error);
          throw error;
        }
      },
    };
  }, [client, receiptClient, onAccessRefused]);
}
