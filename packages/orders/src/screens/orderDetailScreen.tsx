import { Box, Screen, useIsWideLayout } from '@repo/ui';
import type { ApiError } from '@repo/api-client';
import { Fragment, useEffect, useState, type ReactNode } from 'react';

import { CustomerCard } from '../components/customerCard';
import { OrderActionsPanel } from '../components/orderActionsPanel';
import { OrderDetailLoading, OrderDetailMessage } from '../components/orderDetailStates';
import { OrderHeader } from '../components/orderHeader';
import { OrderItemsCard } from '../components/orderItemsCard';
import { OrderNotice } from '../components/orderNotice';
import { OrderStateSummary } from '../components/orderStateSummary';
import { OrderTotalsCard } from '../components/orderTotalsCard';
import { PaymentCard } from '../components/paymentCard';
import { ReturnCard } from '../components/returnCard';
import { ReadOnlyReturnPosition } from '../components/returnPositionReadOnly';
import { ORDER_DETAIL_STRINGS } from '../constants';
import { useOrderDetail, type OrderDetailReadProof } from '../hooks/useOrderDetail';
import { useOrderDirectoryOpening } from '../hooks/ledgerRecovery';
import type { OrderWorkspaceScope, OrderErrorView } from '../types';
import { buildOrderScopeKey, toOrderErrorView } from '../utils';

export type OrderDetailScreenProps = {
  /** The order id from the route. */
  orderId: string;
  /** The signed-in user, the workspace the order belongs to and what that member may do there. */
  workspace: OrderWorkspaceScope;
  /** Returns to the order list; omitted where the screen has no list to return to. */
  onBack?: () => void;
  /** Called once when the server refuses the read (401, 403 or 404), so the app can refresh the access it holds. */
  onAccessLost?: () => void;
  /**
   * Turns on the return stock record and the restock. Only a host that checked the session, user, workspace and
   * API client agree should pass it; left off, the rest of the detail works and no stock record is read.
   */
  returnStockEnabled?: boolean;
  /** Actual canonical read-only admission, independent of restock write gate. */
  returnPositionReadOnly?: boolean;
  /** Read-only optional host slot, admitted only by the exact settled order detail opening. */
  invoiceDraft?: (proof: OrderDetailReadProof, refuse: (error: ApiError) => void) => ReactNode;
};

/** Heading of a failed read, chosen by the kind of failure. */
function readFailureTitle(error: OrderErrorView): string {
  if (error.kind === 'notFound') {
    return ORDER_DETAIL_STRINGS.notFoundTitle;
  }
  if (error.kind === 'forbidden') {
    return ORDER_DETAIL_STRINGS.forbiddenTitle;
  }
  return ORDER_DETAIL_STRINGS.loadErrorTitle;
}

/**
 * The order detail: the header and state badges, the steps the state allows, totals, payment, return,
 * items, customer and a state summary. Reads come from the server; every change is sent as one step and
 * shown only after the server confirms it. Wide layouts split the sections into two columns; narrow ones
 * stack them with the steps and totals first.
 */
export function OrderDetailScreen(props: OrderDetailScreenProps) {
  const { orderId, workspace } = props;
  const scopeKey = buildOrderScopeKey({ ...workspace, orderId });

  return <OrderDetailContent key={scopeKey} {...props} />;
}

/** The screen body for one user, workspace, role and order; it is remounted whenever any of them changes, so no local state outlives its scope. */
function OrderDetailContent({
  orderId,
  workspace,
  onBack,
  onAccessLost,
  returnStockEnabled = false,
  returnPositionReadOnly = false,
  invoiceDraft,
}: OrderDetailScreenProps) {
  const target = {
    userId: workspace.userId,
    workspaceId: workspace.workspaceId,
    orderId,
    permissions: workspace.permissions,
  };
  const [historyRefusal, setHistoryRefusal] = useState<ApiError>();
  const directoryOpening = useOrderDirectoryOpening();
  const detail = useOrderDetail(target, historyRefusal);
  const isAccessLost = detail.isAccessLost;

  // Tells the app once that access was refused, so it can refresh the permissions it holds.
  useEffect(() => {
    if (isAccessLost) onAccessLost?.();
    // The callback is read once per refusal, not on every identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAccessLost]);
  const isWide = useIsWideLayout();
  const order = detail.data;
  const readError = detail.isError ? toOrderErrorView(detail.error) : null;

  if (!order) {
    return (
      <Screen contentContainerClassName="gap-4 p-4 lg:p-6" testID="order-detail-screen">
        {readError ? (
          <OrderDetailMessage
            action={readFailureAction(readError, () => void detail.refetch(), onBack)}
            body={readError.message}
            testID="order-detail-read-error"
            title={readFailureTitle(readError)}
          />
        ) : (
          <OrderDetailLoading onBack={onBack} />
        )}
      </Screen>
    );
  }

  const reload = () => void detail.refetch();
  const permissions = workspace.permissions;
  const header = <OrderHeader onBack={onBack} order={order} />;
  const actions = (
    <OrderActionsPanel onReload={reload} order={order} permissions={permissions} target={target} />
  );
  const totals = <OrderTotalsCard totals={order.totals} />;
  const payment = (
    <PaymentCard
      order={order}
      permissions={permissions}
      target={target}
      onHistoryAccessLost={setHistoryRefusal}
    />
  );
  const returnCard = (
    <ReturnCard
      onAccessLost={setHistoryRefusal}
      order={order}
      permissions={permissions}
      stockRecordEnabled={returnPositionReadOnly ? false : returnStockEnabled}
      readOnlyPosition={
        returnPositionReadOnly &&
        directoryOpening &&
        detail.settledProof?.isCurrent() &&
        !readError &&
        order.returnStatus !== 'none' ? (
          <ReadOnlyReturnPosition order={order} target={target} proof={detail.settledProof} />
        ) : undefined
      }
      target={target}
    />
  );
  // Ledger summaries can change independently of the order version. Every changed snapshot
  // or refetch retires the preview rather than displaying an earlier remaining amount.
  const invoice =
    invoiceDraft && detail.settledProof && detail.settledProof.isCurrent() && !readError ? (
      <Fragment key={JSON.stringify([order.id, order.version, order.payment])}>
        {invoiceDraft(detail.settledProof, (error) => {
          if (directoryOpening) directoryOpening.reportRefusal(target, error);
          else setHistoryRefusal(error);
        })}
      </Fragment>
    ) : null;
  const items = <OrderItemsCard items={order.items} />;
  const customer = <CustomerCard order={order} />;
  const summary = <OrderStateSummary order={order} />;
  const staleNotice = readError ? (
    <OrderNotice error={readError} onRetry={reload} testID="order-refresh-error" />
  ) : null;

  return (
    <Screen contentContainerClassName="gap-4 p-4 lg:p-6" testID="order-detail-screen">
      {isWide ? (
        <Box className="flex-row items-start gap-6">
          <Column>
            {header}
            {staleNotice}
            {items}
            {customer}
            {summary}
          </Column>
          <Column width="side">
            {actions}
            {totals}
            {payment}
            {returnCard}
            {invoice}
          </Column>
        </Box>
      ) : (
        <Column>
          {header}
          {staleNotice}
          {actions}
          {totals}
          {payment}
          {returnCard}
          {invoice}
          {items}
          {customer}
          {summary}
        </Column>
      )}
    </Screen>
  );
}

/** A vertical stack of sections; the side column takes a fixed width on wide layouts and the main column takes the rest. */
function Column({ children, width = 'main' }: { children: ReactNode; width?: 'main' | 'side' }) {
  return (
    <Box className={width === 'side' ? 'w-full min-w-0 gap-4 lg:w-96' : 'min-w-0 flex-1 gap-4'}>
      {children}
    </Box>
  );
}

/** The one recovery a failed read offers: a retry for a transient failure, or a way back for a missing order. */
function readFailureAction(
  error: OrderErrorView,
  onRetry: () => void,
  onBack: (() => void) | undefined
): { label: string; onPress: () => void } | undefined {
  if ((error.kind === 'notFound' || error.kind === 'forbidden') && onBack) {
    return { label: ORDER_DETAIL_STRINGS.backLabel, onPress: onBack };
  }
  if (error.kind === 'network' || error.kind === 'unknown') {
    return { label: ORDER_DETAIL_STRINGS.retryLabel, onPress: onRetry };
  }
  return undefined;
}
