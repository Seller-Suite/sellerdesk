import { Menu, Pressable, Text, useScreenSize, type MenuItem } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { formatOrderStatus } from '../utils';

import {
  QUICK_EDIT_ANCHOR_CLASSES,
  QUICK_EDIT_STRINGS,
  QUICK_EDIT_TRIGGER_CLASSES,
} from './constants';
import type {
  QuickEditIntent,
  QuickEditOrderRow,
  QuickEditRequest,
  QuickEditScope,
  QuickEditTarget,
} from './types';
import {
  buildQuickEditTarget,
  hasQuickEditScope,
  hasQuickEditRowIdentity,
  resolveQuickEditIntent,
  selectQuickEditActions,
} from './utils';

export type OrderStatusQuickEditProps = {
  /** The active session user, workspace and permissions; null or undefined while any of them is missing. */
  scope: QuickEditScope | null | undefined;
  /** The current canonical list row for this order. */
  row: QuickEditOrderRow;
  /** Blocks the trigger and every row, for example while the owner is busy with another step. */
  disabled?: boolean;
  /** Explicit opt-in for local prototype intents. Default: detail only, never a write capability. */
  allowStepIntents?: boolean;
  /** Receives the local intent of a press; the owner decides what, if anything, to send. */
  onIntent: (intent: QuickEditIntent) => void;
  testID?: string;
};

/** Each access/row/enabled visit owns a separate menu; old callbacks are invalidated on remount. */
export function OrderStatusQuickEdit(props: OrderStatusQuickEditProps) {
  const { scope, row, disabled = false, allowStepIntents = false } = props;
  const isPhone = useScreenSize() === 'mobile';
  const targetKey = hasQuickEditScope(scope)
    ? JSON.stringify(buildQuickEditTarget(scope, row))
    : 'no-scope';
  return (
    <QuickEditTargetMenu
      key={JSON.stringify([targetKey, row.orderNumber, disabled, isPhone, allowStepIntents])}
      {...props}
      isPhone={isPhone}
    />
  );
}

/** One opening carries a unique in-memory identity, never a server version. */
type MenuVisit = { target: QuickEditTarget };

/** Local responsive menu. It consumes one intent per opening and rechecks the committed row and scope. */
function QuickEditTargetMenu({
  scope,
  row,
  disabled = false,
  allowStepIntents = false,
  onIntent,
  testID,
  isPhone,
}: OrderStatusQuickEditProps & { isPhone: boolean }) {
  const anchorRef = useRef<View>(null);
  const [openVisit, setOpenVisit] = useState<MenuVisit | null>(null);
  const activeVisit = useRef<MenuVisit | null>(null);
  const live = useRef<{
    scope: typeof scope;
    row: QuickEditOrderRow;
    disabled: boolean;
    allowStepIntents: boolean;
    onIntent: typeof onIntent;
  } | null>(null);

  // Commit the latest owner and target before allowing retained imperative callbacks.
  useLayoutEffect(() => {
    live.current = { scope, row, disabled, allowStepIntents, onIntent };
  });
  useLayoutEffect(
    () => () => {
      live.current = null;
      activeVisit.current = null;
    },
    []
  );

  const isReady = hasQuickEditScope(scope) && hasQuickEditRowIdentity(row) && !disabled;
  const isOpen = isReady && openVisit !== null;

  /** Consumes only this opening; an old close cannot dismiss a later opening. */
  function consumeVisit(visit: MenuVisit) {
    if (activeVisit.current !== visit) return false;
    activeVisit.current = null;
    setOpenVisit((current) => (current === visit ? null : current));
    return true;
  }

  /** The shared Menu closes immediately before calling its item in the same stack. */
  function closeMenu(visit: MenuVisit) {
    if (activeVisit.current !== visit) return;
    setOpenVisit((current) => (current === visit ? null : current));
    // Allow that synchronous selection to consume the visit; otherwise a dismiss expires it
    // before a later event can use its old callback. No timer, request or delayed intent.
    void Promise.resolve().then(() => {
      if (activeVisit.current === visit) activeVisit.current = null;
    });
  }

  /** Builds a callback that cannot act after dismissal, a different opening or a changed target. */
  function createPressHandler(request: QuickEditRequest, visit: MenuVisit) {
    return function handleQuickEditPress() {
      const latest = live.current;
      if (!latest || latest.disabled || activeVisit.current !== visit) return;
      if (request.kind === 'action' && !latest.allowStepIntents) return;
      const intent = resolveQuickEditIntent(request, visit.target, latest.scope, latest.row);
      if (!consumeVisit(visit)) return;
      if (intent) latest.onIntent(intent);
    };
  }

  /** Lists only allowed steps followed by open-detail, without making a request. */
  function buildMenuItems(visit: MenuVisit, activeScope: QuickEditScope): MenuItem[] {
    const selection = selectQuickEditActions(activeScope, row);
    const steps: MenuItem[] =
      allowStepIntents && selection.kind === 'actions'
        ? selection.actions.map((action) => ({
            key: action.id,
            label: action.label,
            destructive: action.destructive,
            onPress: createPressHandler({ kind: 'action', actionId: action.id }, visit),
          }))
        : [];
    return [
      ...steps,
      {
        key: 'openDetail',
        label: QUICK_EDIT_STRINGS.openDetail,
        onPress: createPressHandler({ kind: 'detail' }, visit),
      },
    ];
  }

  /** Opens a fresh one-shot visit for the live target, or consumes the open visit on toggle. */
  function toggleMenu() {
    const latest = live.current;
    if (
      !latest ||
      latest.disabled ||
      !hasQuickEditScope(latest.scope) ||
      !hasQuickEditRowIdentity(latest.row)
    )
      return;
    if (openVisit) {
      consumeVisit(openVisit);
      return;
    }
    const visit = { target: buildQuickEditTarget(latest.scope, latest.row) };
    activeVisit.current = visit;
    setOpenVisit(visit);
  }

  const statusLabel = formatOrderStatus(row.status);

  return (
    <View
      className={`${QUICK_EDIT_ANCHOR_CLASSES} self-start${isOpen ? ' z-10' : ''}`}
      testID={testID}
    >
      <Pressable
        ref={anchorRef}
        accessibilityRole="button"
        accessibilityLabel={`${allowStepIntents ? 'Change status of order' : 'Order status'} ${row.orderNumber}, currently ${statusLabel}`}
        accessibilityState={{ disabled: !isReady, expanded: isOpen }}
        className={QUICK_EDIT_TRIGGER_CLASSES}
        disabled={!isReady}
        onPress={toggleMenu}
      >
        <Text>{statusLabel}</Text>
      </Pressable>
      {hasQuickEditScope(scope) ? (
        <Menu
          anchorRef={isPhone ? undefined : anchorRef}
          closeLabel={QUICK_EDIT_STRINGS.close}
          isOpen={isOpen}
          items={isOpen && openVisit ? buildMenuItems(openVisit, scope) : []}
          onClose={() => {
            if (openVisit) closeMenu(openVisit);
          }}
          title={`Order ${row.orderNumber} status`}
        />
      ) : null}
    </View>
  );
}
