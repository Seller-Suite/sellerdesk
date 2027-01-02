import { ApiClientProvider, type ApiClient } from '@repo/api-client';
import {
  CustomerErasureImpactReview,
  type PrivateReadVisit,
  type CustomerErasureImpactReviewProps,
} from '@repo/orders';
import { useLayoutEffect, useRef } from 'react';
import { View } from 'react-native';

import { CUSTOMER_ERASURE_REVIEW_PERMISSION } from './constants';
import type { CustomerDirectoryScope } from './types';

type ActorProof = NonNullable<CustomerErasureImpactReviewProps['target']['actorProof']>;
type Props = {
  scope: CustomerDirectoryScope;
  customerId: string;
  actorProof: ActorProof;
  client: ApiClient;
  visit: PrivateReadVisit;
  isErasureVisitCurrent: () => boolean;
};

/** Counts only, from the actual profile's canonical member and current opening. Genuine late
 * refusals may refuse their exact still-owned directory actor, never a replacement visit. */
export function CustomerErasureReview({
  scope,
  customerId,
  actorProof,
  client,
  visit,
  isErasureVisitCurrent,
}: Props) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!scope.permissions.includes(CUSTOMER_ERASURE_REVIEW_PERMISSION)) return null;
  const openingVisit: PrivateReadVisit = {
    refused: visit.refused,
    refuse: () => {
      if (isErasureVisitCurrent()) visit.refuse();
    },
    isCurrent: () => mounted.current && visit.isCurrent() && actorProof.isCurrent(),
  };
  return (
    <View className="mt-3 rounded-lg border border-border bg-card p-4">
      <ApiClientProvider client={client}>
        <CustomerErasureImpactReview
          authorizationVisit={openingVisit}
          target={{
            userId: scope.userId,
            sessionId: scope.sessionId,
            sessionUserId: scope.sessionUserId,
            workspaceId: scope.workspaceId,
            permissions: scope.permissions,
            customerId,
            ready: true,
            actorProof,
          }}
        />
      </ApiClientProvider>
    </View>
  );
}
