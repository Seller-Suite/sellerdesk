import { orderCurrencySchema } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CreateOrderHost } from '../createOrderHost';
import { useOrderClientId } from '../hooks';
import { OrdersScreen } from '../ordersScreen';
import {
  CREATE_ORDER_LABELS,
  CREATE_ORDER_PERMISSIONS,
  MANUAL_ORDER_CREATE_MOUNT_ENABLED,
} from './constants';
import { createOrderConnectionProof } from './connection';
import type { CreateOrderConnectionProof, CreateOrderOwner } from './types';
import { getCreateOrderOwner, nextCreateOrderOpenId } from './utils';

type OpenVisit = { scope: string; openId: string };

/**
 * Orders route: the read-only landing. The Create order entry is hard-off while
 * MANUAL_ORDER_CREATE_MOUNT_ENABLED is false. When it is on, the entry appears only while the server reports the
 * default-off create capability for this member, workspace and currency. The landing is unmounted while an
 * opening is shown, so closing always refetches it and drops its private rows.
 */
export function OrdersWithCreateOrder({
  owner = getCreateOrderOwner(),
  connection = createOrderConnectionProof,
}: {
  owner?: CreateOrderOwner;
  connection?: CreateOrderConnectionProof;
}) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const clientId = useOrderClientId();
  const [visit, setVisit] = useState<OpenVisit | null>(null);
  const [epoch, setEpoch] = useState(0);
  const permissions = selectedWorkspace?.permissions ?? [];
  const scope = JSON.stringify([
    session.data?.session?.id,
    session.data?.session?.userId,
    session.data?.user?.id,
    selectedWorkspace?.id,
    [...permissions].sort(),
    clientId,
  ]);
  // A session, workspace, permission or transport change retires the opening for good.
  if (visit && visit.scope !== scope) setVisit(null);
  const openId = MANUAL_ORDER_CREATE_MOUNT_ENABLED && visit?.scope === scope ? visit.openId : null;
  const live = useRef({ scope, openId });
  useLayoutEffect(() => {
    live.current = { scope, openId };
  });
  const ready = isSelectionReady && !session.isPending && !session.isRefetching && !session.error;
  const connected = useSyncExternalStore(
    connection.subscribe,
    () => connection.getSnapshot() !== null,
    () => false
  );

  // Close only the opening the pressed control belongs to, then make the next landing and capability read fresh.
  const closeOpening = useCallback((forOpenId: string) => {
    if (live.current.openId !== forOpenId) return;
    setVisit(null);
    setEpoch((value) => value + 1);
  }, []);

  // Open one fresh opening only for the scope the pressed entry was rendered for.
  function openOpening(forScope: string) {
    if (live.current.scope !== forScope) return;
    let nextId: string;
    try {
      nextId = nextCreateOrderOpenId();
    } catch {
      return;
    }
    setVisit({ scope: forScope, openId: nextId });
  }

  if (openId)
    return (
      <CreateOrderOpening
        key={openId}
        owner={owner}
        openId={openId}
        ready={ready}
        connection={connection}
        onClose={() => closeOpening(openId)}
      />
    );
  const canTryCreate =
    MANUAL_ORDER_CREATE_MOUNT_ENABLED &&
    ready &&
    Boolean(selectedWorkspace) &&
    session.data?.session?.userId === session.data?.user?.id &&
    Boolean(session.data?.session?.id) &&
    CREATE_ORDER_PERMISSIONS.every((permission) => permissions.includes(permission));
  // Native has no verified physical connection signal yet, so it never reads capability or opens an editor.
  const createNotice = canTryCreate && !connected ? connectionNotice() : null;
  return (
    <OrdersScreen
      headerAction={
        createNotice ? (
          <Text variant="body" className="mb-3 text-muted-foreground" testID="create-order-notice">
            {createNotice}
          </Text>
        ) : canTryCreate && connected && selectedWorkspace ? (
          <CreateOrderEntry
            key={`create-order-entry-${epoch}`}
            workspaceId={selectedWorkspace.id}
            epoch={epoch}
            connection={connection}
            onOpen={() => openOpening(scope)}
          />
        ) : null
      }
    />
  );
}

// Say why the entry is absent for a member who otherwise holds every permission.
function connectionNotice(): string {
  return Platform.OS === 'web' ? CREATE_ORDER_LABELS.offline : CREATE_ORDER_LABELS.webOnly;
}

/**
 * One opening: back control, the actual host, and a terminal notice once its access is lost. Full screen on
 * a narrow window; from the large breakpoint a centred, bounded panel so a wide web window stays readable.
 */
function CreateOrderOpening({
  owner,
  openId,
  ready,
  connection,
  onClose,
}: {
  owner: CreateOrderOwner;
  openId: string;
  ready: boolean;
  connection: CreateOrderConnectionProof;
  onClose: () => void;
}) {
  const [lost, setLost] = useState(false);
  // Retire this opening's editor for good once its access is refused; the notice stays until Back.
  const handleAccessLost = useCallback(() => setLost(true), []);
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6 lg:pb-6">
      <View className="min-h-0 w-full max-w-5xl flex-1 gap-3 self-center">
        <View className="flex-row items-center justify-between gap-3">
          <Text accessibilityRole="header" variant="title">
            {CREATE_ORDER_LABELS.title}
          </Text>
          <Button label={CREATE_ORDER_LABELS.back} variant="secondary" onPress={onClose} />
        </View>
        <View className="min-h-0 flex-1">
          {lost ? (
            <Text accessibilityRole="alert">{CREATE_ORDER_LABELS.unavailable}</Text>
          ) : !ready ? (
            <Text accessibilityLiveRegion="polite">{CREATE_ORDER_LABELS.checking}</Text>
          ) : (
            <CreateOrderHost
              coordinator={owner}
              openId={openId}
              connection={connection}
              onAccessLost={handleAccessLost}
            />
          )}
        </View>
      </View>
    </View>
  );
}

/** Shown only for a member holding every needed permission; reads no data for anyone else. */
function CreateOrderEntry({
  workspaceId,
  epoch,
  connection,
  onOpen,
}: {
  workspaceId: string;
  epoch: number;
  connection: CreateOrderConnectionProof;
  onOpen: () => void;
}) {
  const read = useWorkspaceWriteCapabilities({ enabled: true, visitId: epoch, connection });
  const capability = read.capability;
  const canCreate = Boolean(
    capability?.canCreateOrder &&
    capability.workspaceId === workspaceId &&
    orderCurrencySchema.safeParse(capability.currency).success
  );
  if (!canCreate) return null;

  // Open only from a capability proof that is still the live read.
  function openOrder() {
    if (read.isCurrent(capability)) onOpen();
  }

  return (
    <View className="mb-3 flex-row justify-end">
      <Button label={CREATE_ORDER_LABELS.open} onPress={openOrder} />
    </View>
  );
}
