import { CustomerErasureImpactReview, type PrivateReadVisit } from '@repo/orders';
import { useLayoutEffect, useRef } from 'react';
import { View } from 'react-native';

import { CUSTOMER_ERASURE_REVIEW_PERMISSION } from './constants';
import type { CustomerDirectoryScope } from './types';

type Props = {
  /** The coherent session, client, workspace and permissions of the directory visit this profile belongs to. */
  scope: CustomerDirectoryScope;
  /** The profile that is open; it must already be the validated answer for the selected customer. */
  customerId: string;
  /** True while the session and workspace selection are settled; the directory unmounts its reads otherwise. */
  ready: boolean;
  /** The directory's own refusal latch, shared so a refusal here and in the directory refuse each other. */
  visit: PrivateReadVisit;
};

/**
 * Shows the counts-only erasure impact review for one open profile, only to a member who holds `customers.erase`.
 * The caller remounts it (by key) for every opening of a profile. A refusal that arrives after this opening was
 * retired, by a profile switch, a back, a search or a lost readiness, is dropped instead of latching the
 * directory's visit, because that read no longer speaks for anything the member is looking at.
 */
export function CustomerErasureReview({ scope, customerId, ready, visit }: Props) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!scope.permissions.includes(CUSTOMER_ERASURE_REVIEW_PERMISSION)) return null;

  // The shared visit as this opening sees it: it can refuse, or be refused, only while this opening is mounted.
  const openingVisit: PrivateReadVisit = {
    refused: visit.refused,
    refuse: () => {
      if (mounted.current) visit.refuse();
    },
    isCurrent: () => mounted.current && visit.isCurrent(),
  };
  return (
    <View className="mt-3 rounded-lg border border-border bg-card p-4">
      <CustomerErasureImpactReview
        authorizationVisit={openingVisit}
        target={{
          userId: scope.userId,
          sessionId: scope.sessionId,
          sessionUserId: scope.sessionUserId,
          workspaceId: scope.workspaceId,
          permissions: scope.permissions,
          customerId,
          ready,
        }}
      />
    </View>
  );
}
