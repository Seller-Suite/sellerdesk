import { Box, Button, Text } from '@repo/ui';
import type { Permission } from '@repo/contracts';
import { useState } from 'react';

import type { OrderStepRequest, OrderTarget } from '../api/orderRequests';
import { listAvailableOrderActions } from '../actionRules';
import {
  ORDER_ACTION_GROUP_HEADINGS,
  ORDER_ACTION_GROUPS,
  ORDER_ACTION_LABELS,
  ORDER_DETAIL_STRINGS,
  ORDER_STEP_SUCCESS_MESSAGES,
} from '../constants';
import { useOrderStep } from '../hooks/useOrderStep';
import type {
  AvailableOrderAction,
  OrderActionId,
  OrderDetailView,
  OrderErrorView,
} from '../types';
import { toOrderErrorView } from '../utils';

import { CancelOrderDialog } from './cancelOrderDialog';
import { OrderNotice } from './orderNotice';
import { SectionCard } from './sectionCard';

export type OrderActionsPanelProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
  /** Refetches the order, so a refused step can be looked at again before the seller decides what to do. */
  onReload: () => void;
};

/** Whether a failed step should offer a reload: the order must be looked at again before anything else is sent. */
function needsReloadAfterStep(error: OrderErrorView): boolean {
  return (
    error.kind === 'versionConflict' ||
    error.kind === 'network' ||
    error.kind === 'unknown' ||
    error.kind === 'notFound'
  );
}

/**
 * The order steps the current state allows, in three groups. A step the member may not take is shown
 * disabled with the reason; cancelling asks first. Each step is sent once, and the order is refetched
 * whatever the answer, so the screen never shows a state the server did not confirm.
 */
export function OrderActionsPanel({
  order,
  target,
  permissions,
  onReload,
}: OrderActionsPanelProps) {
  const step = useOrderStep(target);
  const [lastRequest, setLastRequest] = useState<OrderStepRequest | null>(null);
  const [isCancelDialogOpen, setIsCancelDialogOpen] = useState(false);
  const availableActions = listAvailableOrderActions(order, permissions);
  const groups = ORDER_ACTION_GROUPS.map((group) =>
    availableActions.filter((action) => group.includes(action.id))
  );
  const hasAnyAction = availableActions.length > 0;
  const error = step.isError ? toOrderErrorView(step.error) : null;

  /** Sends one step with the version the screen shows, and remembers it for the success line. */
  function runStep(id: OrderActionId) {
    const request: OrderStepRequest = { id, expectedVersion: order.version };
    setLastRequest(request);
    step.mutate(request);
  }

  /** Starts a step, asking first for the cancel because it releases stock. */
  function handleActionPress(id: OrderActionId) {
    if (id === 'cancel') {
      setIsCancelDialogOpen(true);
      return;
    }
    runStep(id);
  }

  /** Closes the dialog and sends the cancel once the seller confirms it. */
  function confirmCancel() {
    setIsCancelDialogOpen(false);
    runStep('cancel');
  }

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.actionsHeading} testID="order-actions">
      {step.isSuccess && lastRequest ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-success"
          testID="order-action-success"
          variant="label"
        >
          {ORDER_STEP_SUCCESS_MESSAGES[lastRequest.id]}
        </Text>
      ) : null}
      {error ? (
        <OrderNotice
          error={error}
          onReload={needsReloadAfterStep(error) ? onReload : undefined}
          testID="order-action-error"
        />
      ) : null}
      {error && (error.kind === 'network' || error.kind === 'unknown') ? (
        <Text className="text-muted-foreground" variant="caption">
          {ORDER_DETAIL_STRINGS.unconfirmedChangeNote}
        </Text>
      ) : null}
      {groups.map((actions, index) =>
        actions.length > 0 ? (
          <StepGroup
            key={ORDER_ACTION_GROUP_HEADINGS[index]}
            actions={actions}
            heading={ORDER_ACTION_GROUP_HEADINGS[index] ?? ''}
            isPending={step.isPending}
            onPress={handleActionPress}
          />
        ) : null
      )}
      {hasAnyAction ? null : (
        <Text className="text-muted-foreground" testID="order-no-actions" variant="body">
          {ORDER_DETAIL_STRINGS.noActions}
        </Text>
      )}
      {availableActions.some((action) => !action.permitted) ? (
        <Text className="text-muted-foreground" testID="order-step-role-note" variant="caption">
          {ORDER_DETAIL_STRINGS.stepRoleNote}
        </Text>
      ) : null}
      {order.status === 'cancelled' || order.status === 'returned' ? (
        <Text className="text-muted-foreground" variant="caption">
          {ORDER_DETAIL_STRINGS.terminalNote}
        </Text>
      ) : null}
      <CancelOrderDialog
        onConfirm={confirmCancel}
        onKeep={() => setIsCancelDialogOpen(false)}
        pending={step.isPending}
        visible={isCancelDialogOpen}
      />
    </SectionCard>
  );
}

/** One group of steps under its heading; the first step is the primary action and a step the role may not take is disabled with its reason. */
function StepGroup({
  actions,
  heading,
  isPending,
  onPress,
}: {
  actions: readonly AvailableOrderAction[];
  heading: string;
  isPending: boolean;
  onPress: (id: OrderActionId) => void;
}) {
  return (
    <Box
      className="gap-2 border-t border-border pt-3"
      testID={`order-actions-${heading.toLowerCase()}`}
    >
      <Text accessibilityRole="header" className="text-muted-foreground" variant="label">
        {heading}
      </Text>
      <Box className="flex-row flex-wrap gap-2">
        {actions.map((action, index) => (
          <Button
            accessibilityHint={action.permitted ? undefined : ORDER_DETAIL_STRINGS.stepRoleNote}
            disabled={!action.permitted || isPending}
            key={action.id}
            label={ORDER_ACTION_LABELS[action.id]}
            onPress={() => onPress(action.id)}
            testID={`order-action-${action.id}`}
            variant={index === 0 ? 'primary' : 'secondary'}
          />
        ))}
      </Box>
    </Box>
  );
}
