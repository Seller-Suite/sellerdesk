import { useApiClient, type ApiClient, type ApiError } from '@repo/api-client';
import { Box, Button, Text } from '@repo/ui';
import { useState, useSyncExternalStore } from 'react';

import { OrderNotice } from '../components/orderNotice';
import { ERASURE_IMPACT_ROWS, ERASURE_IMPACT_STRINGS } from './constants';
import type { PrivateReadVisit } from './usePrivateReadVisit';
import type { CustomerPrivacyTarget } from './types';
import { useCustomerErasureImpact } from './useCustomerErasureImpact';
import {
  buildErasureScopeKey,
  canReviewErasureImpact,
  isPrivacyTargetComplete,
  toErasureImpactErrorView,
} from './utils';

export type CustomerErasureImpactReviewProps = {
  target: CustomerPrivacyTarget;
  /** Called once when the server says the member lost access, so the host can leave the screen; never after the visit ends. */
  onAccessLost?: (error: ApiError) => void;
  /**
   * The host screen's private read visit. Pass it so a refusal here also refuses the host's other private
   * reads, and one the host already took hides this review; without it the review keeps its own latch.
   */
  authorizationVisit?: PrivateReadVisit;
};

/** The heading with one line of text, shared by the loading and no-permission placeholders. */
function ReviewPlaceholder({ testID, text }: { testID: string; text: string }) {
  return (
    <Box className="gap-2" testID={testID}>
      <Text accessibilityRole="header" variant="label">
        {ERASURE_IMPACT_STRINGS.heading}
      </Text>
      <Text className="text-muted-foreground" variant="caption">
        {text}
      </Text>
    </Box>
  );
}

/** Shows the counts of one visit; it owns the visit's reads, so it is remounted for every new scope. */
const noSubscribe = () => () => undefined;
const availableByDefault = () => true;
const noServerProof = () => false;

function ScopedReview({
  client,
  target,
  scopeKey,
  onAccessLost,
  authorizationVisit,
}: {
  client: ApiClient;
  target: CustomerPrivacyTarget;
  scopeKey: string;
  onAccessLost?: (error: ApiError) => void;
  authorizationVisit?: PrivateReadVisit;
}) {
  const actorProof = target.actorProof;
  const proofCurrent = useSyncExternalStore(
    actorProof?.subscribe ?? noSubscribe,
    actorProof?.isCurrent ?? availableByDefault,
    actorProof ? noServerProof : availableByDefault
  );
  const { data, error, isPending, refused, refusal, refresh, online } =
    useCustomerErasureImpact({
      client,
      workspaceId: target.workspaceId,
      customerId: target.customerId,
      scopeKey,
      ready: target.ready && proofCurrent,
      onAccessLost,
      authorizationVisit,
      actorProof,
    });

  if (!target.ready || !proofCurrent) {
    return (
      <ReviewPlaceholder testID="erasure-impact-loading" text={ERASURE_IMPACT_STRINGS.loading} />
    );
  }
  if (refused) {
    // A refusal the host's shared visit took has no error of ours; it is still a refusal of access.
    const view = refusal
      ? toErasureImpactErrorView(refusal)
      : { kind: 'forbidden' as const, message: ERASURE_IMPACT_STRINGS.forbidden, fields: {} };
    return <OrderNotice error={view} testID="erasure-impact-error" />;
  }
  if (!online) {
    return <ReviewPlaceholder testID="erasure-impact-offline" text={ERASURE_IMPACT_STRINGS.offline} />;
  }
  if (isPending) {
    return (
      <ReviewPlaceholder testID="erasure-impact-loading" text={ERASURE_IMPACT_STRINGS.loading} />
    );
  }
  if (error) {
    return (
      <OrderNotice
        error={toErasureImpactErrorView(error)}
        onRetry={refresh}
        testID="erasure-impact-error"
      />
    );
  }
  if (!data) {
    return (
      <ReviewPlaceholder testID="erasure-impact-loading" text={ERASURE_IMPACT_STRINGS.loading} />
    );
  }

  const { counts, orderHistoryBlocksErasure } = data;
  return (
    <Box className="gap-3" testID="erasure-impact-review">
      <Text accessibilityRole="header" variant="label">
        {ERASURE_IMPACT_STRINGS.heading}
      </Text>
      <Text testID="erasure-impact-not-supported">{ERASURE_IMPACT_STRINGS.notSupported}</Text>
      <Text testID="erasure-impact-blocking">
        {orderHistoryBlocksErasure
          ? ERASURE_IMPACT_STRINGS.blocked(counts.orders)
          : ERASURE_IMPACT_STRINGS.notBlocked}
      </Text>
      <Box className="gap-1" testID="erasure-impact-counts">
        {ERASURE_IMPACT_ROWS.map(({ key, label }) => (
          <Box
            key={key}
            className="flex-row items-center justify-between gap-2 border-b border-border py-2"
          >
            <Text variant="caption">{label}</Text>
            <Text testID={`erasure-impact-count-${key}`} variant="label">
              {String(counts[key])}
            </Text>
          </Box>
        ))}
      </Box>
      <Text className="text-muted-foreground" testID="erasure-impact-retention" variant="caption">
        {ERASURE_IMPACT_STRINGS.retention}
      </Text>
      <Text className="text-muted-foreground" variant="caption">
        {ERASURE_IMPACT_STRINGS.countsOnly}
      </Text>
      <Button
        label={ERASURE_IMPACT_STRINGS.refresh}
        onPress={refresh}
        size="sm"
        variant="secondary"
      />
    </Box>
  );
}

/**
 * A read-only review of what one customer's order history holds, as counts only. It offers no erasure,
 * shows no personal data, and states the retention decision is still open. Every read is bound to the
 * actual user, session, API client, workspace, permissions and customer; any change replaces the visit,
 * so counts from an earlier visit are never shown, refreshed or kept.
 */
export function CustomerErasureImpactReview({
  target,
  onAccessLost,
  authorizationVisit,
}: CustomerErasureImpactReviewProps) {
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });

  if (!isPrivacyTargetComplete(target)) {
    return (
      <ReviewPlaceholder testID="erasure-impact-loading" text={ERASURE_IMPACT_STRINGS.loading} />
    );
  }
  if (!canReviewErasureImpact(target.permissions)) {
    return target.ready ? (
      <ReviewPlaceholder
        testID="erasure-impact-no-permission"
        text={ERASURE_IMPACT_STRINGS.noPermission}
      />
    ) : (
      <ReviewPlaceholder testID="erasure-impact-loading" text={ERASURE_IMPACT_STRINGS.loading} />
    );
  }
  const scopeKey = buildErasureScopeKey(target, revision);
  return (
    <ScopedReview
      key={scopeKey}
      client={client}
      target={target}
      scopeKey={scopeKey}
      onAccessLost={onAccessLost}
      authorizationVisit={authorizationVisit}
    />
  );
}
