import {
  ApiClientProvider,
  ApiError,
  createScopedApiClient,
  useApiClient,
  type ApiClient,
} from '@repo/api-client';
import {
  createOrderLedgerRecovery,
  OrderDetailScreen,
  OrderDirectoryOpeningProvider,
} from '@repo/orders';
import { Button } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Text, View } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useFocusEffect } from 'expo-router';
import { publicOrderSchema } from '@repo/contracts';

import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { useMountedGate, useOrderAccessVisit } from '../hooks';

import {
  INVOICE_DRAFT_PREVIEW_MOUNT_ENABLED,
  ORDER_DETAIL_HOST_STRINGS,
  ORDERS_READ_PERMISSION,
  RETURN_STOCK_ENABLED,
} from './constants';
import { OrderInvoiceDraftEntry } from './invoiceDraftEntry';
import type { GuardedOrderDetailProps, OrderDetailHostProps } from './types';
import { removePrivateOrderDetailCaches } from './utils';
import { useOrderDirectoryAdmission, useOrderIdentityVisit } from '../orderDirectory/admission';
import type { QuickEditScope } from '../quickEdit/types';
import { isOrderReadRefusal } from '../utils';
import { createDirectOrderRouteLease } from './directRouteLease';

/**
 * The one canonical host of the order detail, for the deep link and the landing embed alike. Its back and
 * access-lost callbacks do nothing once the detail or its owner is retired, so a handler a retired instance
 * retained can neither navigate nor refresh. It is the only place that decides `returnStockEnabled`, and it passes
 * the hard-false RETURN_STOCK_ENABLED. The canonical host separately admits an actor-bound read-only return position.
 */
export function GuardedOrderDetail({
  scope,
  orderId,
  isLive,
  invoiceAuthority,
  returnPositionReadOnly,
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
      returnPositionReadOnly={returnPositionReadOnly}
      workspace={scope}
    />
  );
}

/** The exact same detail lease used by the admitted Orders landing and direct route. */
export function CanonicalOrderDetail({
  client,
  scope,
  memberId,
  recovery,
  orderId,
  isCurrent,
  subscribe,
  sameVisit,
  onReadRefusal,
  onAccessLost,
  onBack,
  fallback,
}: {
  client: ApiClient;
  scope: QuickEditScope;
  memberId: string;
  recovery: ReturnType<typeof createOrderLedgerRecovery>;
  orderId: string;
  isCurrent: () => boolean;
  subscribe: (notify: () => void) => () => void;
  sameVisit: () => boolean;
  onReadRefusal: (status: number) => void;
  onAccessLost: () => void;
  onBack: () => void;
  fallback?: ReactNode;
}) {
  const rootClient = useApiClient();
  const target = { ...scope, orderId };
  const [directoryCurrent] = useState(() => isCurrent);
  const [stableSameVisit] = useState(() => sameVisit);
  const [privateCurrent] = useState(
    () => () => directoryCurrent() && recovery.refusal(target) === null
  );
  const [detailClient] = useState(() => createScopedApiClient(client, privateCurrent));
  if (!detailClient) return fallback ?? <LoadingOrderDetail onBack={onBack} />;
  return (
    <ApiClientProvider client={detailClient}>
      <OrderDirectoryOpeningProvider
        recovery={recovery}
        memberId={memberId}
        isCurrent={privateCurrent}
        subscribe={subscribe}
        onReadRefusal={onReadRefusal}
      >
        <GuardedOrderDetail
          scope={scope}
          orderId={orderId}
          isLive={directoryCurrent}
          invoiceAuthority={{ client: rootClient, memberId, sameVisit: stableSameVisit }}
          returnPositionReadOnly
          onAccessLost={onAccessLost}
          onBack={onBack}
        />
      </OrderDirectoryOpeningProvider>
    </ApiClientProvider>
  );
}

function LoadingOrderDetail({
  onBack,
  connectionUnavailable = false,
}: {
  onBack: () => void;
  connectionUnavailable?: boolean;
}) {
  return (
    <View className="gap-3 p-4">
      <Text testID="order-detail-host-waiting">{ORDER_DETAIL_HOST_STRINGS.waiting}</Text>
      {connectionUnavailable ? <Text>Waiting for a connection to verify order access.</Text> : null}
      <Button label="Back to orders" onPress={onBack} variant="secondary" />
    </View>
  );
}
function DeniedOrderDetail({ onBack, error }: { onBack: () => void; error?: ApiError }) {
  return (
    <View className="gap-3 p-4" testID={error ? 'order-detail-read-error' : undefined}>
      <Text accessibilityRole="alert" testID="order-detail-host-denied">
        {error?.status === 404
          ? 'Order not found'
          : error
            ? 'You cannot view orders'
            : ORDER_DETAIL_HOST_STRINGS.denied}
      </Text>
      <Button label="Back to orders" onPress={onBack} variant="secondary" />
    </View>
  );
}
function AdmissionUnavailable({
  admission,
  onBack,
}: {
  admission: ReturnType<typeof useOrderDirectoryAdmission>;
  onBack: () => void;
}) {
  if (admission.ready && admission.error) {
    if (isOrderReadRefusal(admission.error)) return <DeniedOrderDetail onBack={onBack} />;
    return (
      <View className="gap-3 p-4">
        <Text accessibilityRole="alert">Could not verify order access.</Text>
        <Button label="Try again" onPress={admission.retry} />
        <Button label="Back to orders" onPress={onBack} variant="secondary" />
      </View>
    );
  }
  return (
    <LoadingOrderDetail onBack={onBack} connectionUnavailable={admission.connectionUnavailable} />
  );
}

const unavailable = () => null;
const noSubscribe = () => () => undefined;
function useDirectRouteLease(onBack: () => void) {
  const [lease] = useState(createDirectOrderRouteLease);
  const generation = useSyncExternalStore(lease.subscribe, lease.getSnapshot, unavailable);
  useLayoutEffect(() => {
    lease.setMounted(true);
    return () => lease.setMounted(false);
  }, [lease]);
  useFocusEffect(
    useCallback(() => {
      lease.setFocused(true);
      return () => lease.setFocused(false);
    }, [lease])
  );
  const registration = useRef<object | null>(null);
  const token = {};
  const identityVisit = useOrderIdentityVisit();
  const { selectionProof } = useWorkspaceContext();
  const selected = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscribe,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  useLayoutEffect(() => {
    registration.current = token;
    return () => {
      if (registration.current === token) registration.current = null;
    };
  });
  const back = () => {
    if (
      registration.current === token &&
      identityVisit.isCurrent() &&
      (selectionProof?.getSnapshot() ?? null) === selected &&
      lease.close(generation)
    )
      onBack();
  };
  return { lease, back };
}

/** One accepted member/order visit retains its denial and unresolved ledger registry through
 * authority gaps, never the private order data. Purge before mounting a new exact opening. */
function ScopedOrderDetail({
  orderId,
  scope,
  memberId,
  admission,
  lease,
  onBack,
}: {
  orderId: string;
  scope: QuickEditScope;
  memberId: string;
  admission: ReturnType<typeof useOrderDirectoryAdmission>;
  lease: ReturnType<typeof createDirectOrderRouteLease>;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const client = useApiClient();
  const mounted = useMountedGate();
  const [recovery] = useState(createOrderLedgerRecovery);
  const target = { ...scope, orderId };
  const refusal = useSyncExternalStore(
    recovery.subscribe,
    () => recovery.refusal(target),
    unavailable
  );
  const retirePrivateCaches = useCallback(() => {
    for (const kind of ['detail', 'payment-history', 'return-position'])
      void queryClient.cancelQueries({
        queryKey: ['orders', kind, scope.workspaceId, scope.userId],
      });
    removePrivateOrderDetailCaches(queryClient, scope.workspaceId, scope.userId);
    queryClient.removeQueries({
      queryKey: ['orders', 'return-position', scope.workspaceId, scope.userId],
    });
  }, [queryClient, scope.workspaceId, scope.userId]);
  const refreshAccess = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY }),
    [queryClient]
  );
  const visit = useOrderAccessVisit(() => {
    retirePrivateCaches();
    refreshAccess();
  });
  const [committedOpening, setCommittedOpening] = useState<string | null>(null);
  const { opening } = admission;
  useLayoutEffect(() => {
    retirePrivateCaches();
    // Purge the old same-scope keys before admitting a replacement request opening.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCommittedOpening(opening);
    return retirePrivateCaches;
  }, [opening, retirePrivateCaches]);
  const sameVisit = () =>
    mounted() && lease.isVisitMounted() && admission.isSameVisit() && visit.isCurrent();
  const isCurrent = () => sameVisit() && admission.isCurrent();
  if (visit.refused || refusal)
    return <DeniedOrderDetail onBack={onBack} error={refusal ?? undefined} />;
  if (!opening || committedOpening !== opening || !admission.ready || !admission.isCurrent())
    return <AdmissionUnavailable admission={admission} onBack={onBack} />;
  return (
    <CanonicalOrderDetail
      key={opening}
      client={client}
      scope={scope}
      memberId={memberId}
      recovery={recovery}
      orderId={orderId}
      isCurrent={isCurrent}
      subscribe={admission.subscribe}
      sameVisit={sameVisit}
      onAccessLost={() => {
        if (isCurrent()) refreshAccess();
      }}
      onReadRefusal={(status) => {
        if (!sameVisit()) return;
        if (status === 401 || status === 403) visit.refuse();
        else if (status === 404) {
          retirePrivateCaches();
          refreshAccess();
        }
      }}
      onBack={onBack}
    />
  );
}
function DirectOrderDetail({ orderId, onBack }: { orderId: string; onBack: () => void }) {
  const { lease, back } = useDirectRouteLease(onBack);
  const admission = useOrderDirectoryAdmission(lease);
  const { selectedWorkspace } = useWorkspaceContext();
  if (admission.scope && admission.scopeKey && admission.memberId)
    return (
      <ScopedOrderDetail
        key={admission.scopeKey}
        orderId={orderId}
        scope={admission.scope}
        memberId={admission.memberId}
        admission={admission}
        lease={lease}
        onBack={back}
      />
    );
  if (
    admission.ready &&
    selectedWorkspace &&
    !selectedWorkspace.permissions.includes(ORDERS_READ_PERMISSION)
  )
    return <DeniedOrderDetail onBack={back} />;
  return <AdmissionUnavailable admission={admission} onBack={back} />;
}
function InvalidOrderDetail({ onBack }: { onBack: () => void }) {
  const { back } = useDirectRouteLease(onBack);
  return (
    <View className="gap-3 p-4">
      <Text accessibilityRole="alert">Order not found</Text>
      <Button label="Back to orders" onPress={back} variant="secondary" />
    </View>
  );
}

/** Actual direct order route never falls back to a legacy session-only detail or guesses an id. */
export function OrderDetailHost({ orderId, onBack }: OrderDetailHostProps) {
  const parsed = publicOrderSchema.shape.id.safeParse(orderId);
  if (!parsed.success) return <InvalidOrderDetail onBack={onBack} />;
  const id = parsed.data.toLowerCase();
  return <DirectOrderDetail key={id} orderId={id} onBack={onBack} />;
}
