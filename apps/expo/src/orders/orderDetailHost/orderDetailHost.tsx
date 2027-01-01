import { ApiClientProvider } from '@repo/api-client';
import { OrderDetailScreen } from '@repo/orders';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect } from 'react';
import { Text, View } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { useMountedGate, useOrderClientId } from '../hooks';

import {
  INVOICE_DRAFT_PREVIEW_MOUNT_ENABLED,
  ORDER_DETAIL_HOST_STRINGS,
  ORDERS_READ_PERMISSION,
  RETURN_STOCK_ENABLED,
} from './constants';
import { OrderInvoiceDraftEntry } from './invoiceDraftEntry';
import type { GuardedOrderDetailProps, OrderDetailHostProps } from './types';
import { buildOrderDetailHostKey, removePrivateOrderDetailCaches } from './utils';

/**
 * The one canonical host of the order detail, for the deep link and the landing embed alike. Its back and
 * access-lost callbacks do nothing once the detail or its owner is retired, so a handler a retired instance
 * retained can neither navigate nor refresh. It is the only place that decides `returnStockEnabled`, and it passes
 * the hard-false RETURN_STOCK_ENABLED, so neither path reads a return position or restocks.
 */
export function GuardedOrderDetail({
  scope,
  orderId,
  isLive,
  invoiceAuthority,
  onBack,
  onAccessLost,
}: GuardedOrderDetailProps) {
  const isDetailMounted = useMountedGate();
  const root = useRootSessionDispatch();
  /** Live only while this detail instance and its owner are both still mounted. */
  const isDetailLive = useCallback(() => isDetailMounted() && isLive(), [isDetailMounted, isLive]);
  /** Goes back only for a live detail. */
  function goBack() {
    if (isDetailLive()) onBack();
  }
  /** Reports lost access only for a live detail. */
  function reportAccessLost() {
    if (isDetailLive()) onAccessLost();
  }
  return (
    <OrderDetailScreen
      invoiceDraft={
        INVOICE_DRAFT_PREVIEW_MOUNT_ENABLED && root?.proof?.access?.canUseWorkspace
          ? (detailProof, refuse) => {
              const entry = (
                <OrderInvoiceDraftEntry
                  scope={scope}
                  orderId={orderId}
                  detailProof={detailProof}
                  isLive={isDetailLive}
                  {...(invoiceAuthority
                    ? {
                        expectedDirectoryMemberId: invoiceAuthority.memberId,
                        sameDirectoryVisit: invoiceAuthority.sameVisit,
                      }
                    : {})}
                  onAccessRefused={refuse}
                />
              );
              return invoiceAuthority ? (
                <ApiClientProvider client={invoiceAuthority.client}>{entry}</ApiClientProvider>
              ) : (
                entry
              );
            }
          : undefined
      }
      onAccessLost={reportAccessLost}
      onBack={goBack}
      orderId={orderId}
      returnStockEnabled={RETURN_STOCK_ENABLED}
      workspace={scope}
    />
  );
}

/** Placeholder while the session, workspace selection or transport is not ready. */
function LoadingOrderDetail() {
  return (
    <View className="p-4">
      <Text testID="order-detail-host-waiting">{ORDER_DETAIL_HOST_STRINGS.waiting}</Text>
    </View>
  );
}

/** Plain refusal for a member who may not read orders; nothing is requested. */
function DeniedOrderDetail() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert" testID="order-detail-host-denied">
        {ORDER_DETAIL_HOST_STRINGS.denied}
      </Text>
    </View>
  );
}

/** One live detail for one session, client, workspace, role and order; private caches never outlive it or a readiness outage. */
function ScopedOrderDetail({
  orderId,
  scope,
  ready,
  onBack,
}: OrderDetailHostProps & { scope: GuardedOrderDetailProps['scope']; ready: boolean }) {
  const queryClient = useQueryClient();
  const isMounted = useMountedGate();
  const { workspaceId, userId } = scope;
  // Retires private detail and history reads for this scope; leaves other caches alone.
  useLayoutEffect(() => {
    if (!ready) removePrivateOrderDetailCaches(queryClient, workspaceId, userId);
  }, [ready, queryClient, workspaceId, userId]);
  useLayoutEffect(
    () => () => removePrivateOrderDetailCaches(queryClient, workspaceId, userId),
    [queryClient, workspaceId, userId]
  );
  if (!ready) return <LoadingOrderDetail />;
  if (!scope.permissions.includes(ORDERS_READ_PERMISSION)) return <DeniedOrderDetail />;
  return (
    <GuardedOrderDetail
      isLive={isMounted}
      onAccessLost={() => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY })}
      onBack={onBack}
      orderId={orderId}
      scope={scope}
    />
  );
}

/**
 * Detail for the order route. Nothing is read until the workspace and a settled, coherent session are known: no
 * revalidation in flight and one user on both session records. Any session, user, workspace, role, client or order
 * change retires the instance, so no local state, cache or retained handler outlives its scope.
 */
export function OrderDetailHost({ orderId, onBack }: OrderDetailHostProps) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const clientId = useOrderClientId();
  const userId = data?.user?.id;
  if (!selectedWorkspace || !userId) return <LoadingOrderDetail />;
  const ready =
    isSelectionReady &&
    !isPending &&
    !isRefetching &&
    !error &&
    Boolean(data?.session?.id) &&
    data?.session?.userId === userId;
  const key = buildOrderDetailHostKey({
    sessionId: data?.session?.id ?? '',
    sessionUserId: data?.session?.userId ?? '',
    userId,
    workspaceId: selectedWorkspace.id,
    permissions: selectedWorkspace.permissions,
    clientId,
    orderId,
  });
  return (
    <ScopedOrderDetail
      key={key}
      onBack={onBack}
      orderId={orderId}
      ready={ready}
      scope={{
        userId,
        workspaceId: selectedWorkspace.id,
        permissions: selectedWorkspace.permissions,
      }}
    />
  );
}
