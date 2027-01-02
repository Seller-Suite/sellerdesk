import { Box, Screen, Text, useIsWideLayout } from '@repo/ui';

import { DeadReceiptList } from '../components/deadReceiptList';
import { ReadinessChecks } from '../components/readinessChecks';
import {
  ReadinessFailure,
  ReadinessLoading,
  ReadinessOffline,
  ReadinessUnavailable,
} from '../components/readinessStates';
import { ReadinessVerdict } from '../components/readinessVerdict';
import { ReceiptBreakdown } from '../components/receiptBreakdown';
import { ReceiptCounts } from '../components/receiptCounts';
import { READINESS_STRINGS } from '../constants';
import { useReadinessVisit } from '../hooks/useReadinessVisit';
import { useReceiptHealth } from '../hooks/useReceiptHealth';
import type { ReadinessScope, ReceiptHealthLoader } from '../types';
import {
  buildReadinessScopeKey,
  canReadReadiness,
  isReadinessScopeComplete,
  ReadinessRetiredError,
  toReadinessErrorView,
} from '../utils';

export type InboxReadinessScreenProps = {
  /** The user, session, client, workspace, role and permissions this visit is bound to. */
  scope: ReadinessScope;
  /** Whether the app's session and workspace selection have settled; nothing is read before they have. */
  ready: boolean;
  /** Whether the device is online; offline, nothing is read and no earlier snapshot is shown. */
  online: boolean;
  /** No verified actor-bound transport means no private snapshot, not a pending provider check. */
  available?: boolean;
  /** A new connection epoch retires old queries even if offline/online was batched. */
  connectionEpoch?: number;
  /** Reads the readiness snapshot; bound by the app to the API. */
  load: ReceiptHealthLoader;
  /** Called once when the server refuses the read (401, 403 or 404), so the app can refresh the access it holds. */
  onAccessLost?: () => void;
};

/** The access message shown when this member may not read readiness. */
function AccessDenied() {
  return (
    <ReadinessFailure
      error={{
        kind: 'forbidden',
        message: READINESS_STRINGS.forbiddenBody,
        isAccessLost: true,
      }}
    />
  );
}

/**
 * Read-only setup readiness. The visit is keyed by the whole authorization scope, so a different user,
 * session, client, workspace, role or permission set remounts it and leaves nothing of the old one.
 */
export function InboxReadinessScreen(props: InboxReadinessScreenProps) {
  const scopeKey = buildReadinessScopeKey(props.scope);
  return <ReadinessVisit key={scopeKey} scopeKey={scopeKey} {...props} />;
}

/** One visit: the checks, how received events are doing, channel states and the newest dead receipts. */
function ReadinessVisit({
  scope,
  scopeKey,
  ready,
  online,
  available = true,
  connectionEpoch = 0,
  load,
  onAccessLost,
}: InboxReadinessScreenProps & { scopeKey: string }) {
  const isWide = useIsWideLayout();
  const visit = useReadinessVisit(onAccessLost);
  const mayRead = canReadReadiness(scope.permissions) && isReadinessScopeComplete(scope);
  const { query, accessLost, dispatch } = useReceiptHealth({
    scope,
    scopeKey,
    load,
    visit,
    connectionEpoch,
    enabled: available && mayRead && ready && online,
  });
  // A read that was retired is not a failure to show; the screen keeps loading or closed instead.
  const error =
    query.isError && !(query.error instanceof ReadinessRetiredError)
      ? toReadinessErrorView(query.error)
      : null;

  let body;
  if (!available) {
    body = <ReadinessUnavailable />;
  } else if (!ready) {
    body = <ReadinessLoading />;
  } else if (!mayRead || accessLost) {
    body = <AccessDenied />;
  } else if (!online) {
    // Offline, whatever was read before is not shown: it cannot be told apart from a current result.
    body = <ReadinessOffline />;
  } else if (error) {
    // A failed read hides the earlier snapshot instead of leaving stale numbers beside an error.
    body = <ReadinessFailure error={error} onRetry={dispatch} />;
  } else if (query.data) {
    body = (
      <>
        <ReadinessVerdict
          health={query.data}
          isRefreshing={query.isFetching}
          onRefresh={dispatch}
        />
        <Box className={isWide ? 'flex-row items-start gap-6' : 'gap-6'} testID="readiness-body">
          <Box className={isWide ? 'min-w-0 flex-1' : undefined}>
            <ReadinessChecks checks={query.data.checks} />
          </Box>
          <Box className={isWide ? 'min-w-0 flex-1 gap-6' : 'gap-6'}>
            <ReceiptCounts channels={query.data.channels} receipts={query.data.receipts} />
            {query.isSuccess && !query.isFetching ? (
              <ReceiptBreakdown
                bySource={query.data.receipts.bySource}
                byEventType={query.data.receipts.byEventType}
                failedByError={query.data.receipts.failedByError}
                deadByError={query.data.receipts.deadByError}
              />
            ) : null}
            <DeadReceiptList
              dead={query.data.recentDead}
              total={query.data.receipts.byStatus.dead}
            />
          </Box>
        </Box>
      </>
    );
  } else {
    body = <ReadinessLoading />;
  }

  return (
    <Screen testID="inbox-readiness-screen">
      <Box className="gap-1">
        <Text accessibilityRole="header" variant="heading">
          {READINESS_STRINGS.title}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {READINESS_STRINGS.intro}
        </Text>
      </Box>
      {body}
    </Screen>
  );
}
