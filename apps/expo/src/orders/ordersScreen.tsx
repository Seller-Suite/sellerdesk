import {
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  orderSearchTextSchema,
  type OrderListItem,
  type OrderStatus,
} from '@repo/contracts';
import { useApiClient } from '@repo/api-client';
import { OrderDetailScreen } from '@repo/orders';
import { Button, Text, TextInput } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { ORDER_QUEUES, type OrderQueue } from './constants';
import { useOrderAccessVisit, useOrderList, type OrderAccessVisit } from './hooks';
import { OrderStatusQuickEdit } from './quickEdit/orderStatusQuickEdit';
import type { QuickEditIntent, QuickEditScope } from './quickEdit/types';
import { isQuickEditTargetCurrent } from './quickEdit/utils';
import { formatOrderMoney, formatOrderStatus, isOrderReadRefusal } from './utils';

/** Sibling detail and status controls avoid nested buttons; no row contains private customer data. */
function OrderRow({
  order,
  scope,
  onOpen,
}: {
  order: OrderListItem;
  scope: QuickEditScope;
  onOpen: (orderId: string) => void;
}) {
  const live = useRef<{
    order: OrderListItem;
    scope: QuickEditScope;
    onOpen: typeof onOpen;
  } | null>(null);
  useLayoutEffect(() => {
    live.current = { order, scope, onOpen };
    return () => {
      live.current = null;
    };
  });

  /** Opens only the current mounted row's authoritative detail. */
  function openDetail() {
    const current = live.current;
    if (current) current.onOpen(current.order.id);
  }

  /** No list write capability or version exists; only an actual current detail intent is handled. */
  function handleStatusIntent(intent: QuickEditIntent) {
    const current = live.current;
    if (
      current &&
      intent.kind === 'openDetail' &&
      isQuickEditTargetCurrent(intent.target, current.scope, current.order)
    ) {
      current.onOpen(current.order.id);
    }
  }

  return (
    <View className="mb-3 gap-2 rounded-lg border border-border bg-card p-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open order ${order.orderNumber}`}
        onPress={openDetail}
        className="gap-2 active:opacity-80"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text variant="title">{order.orderNumber}</Text>
          <Text>{formatOrderMoney(order.currency, order.totalMinor)}</Text>
        </View>
        <Text>
          {formatOrderStatus(order.paymentStatus)} · {formatOrderStatus(order.fulfilmentStatus)}
        </Text>
        {order.returnStatus !== 'none' ? (
          <Text>Return: {formatOrderStatus(order.returnStatus)}</Text>
        ) : null}
        <Text className="text-muted-foreground">
          {order.unitCount} units · Remaining{' '}
          {formatOrderMoney(order.currency, order.payment.remainingMinor)}
        </Text>
      </Pressable>
      <OrderStatusQuickEdit
        allowStepIntents={false}
        onIntent={handleStatusIntent}
        row={order}
        scope={scope}
      />
    </View>
  );
}

/** One authorization visit per session, client, workspace and permission set; one real refusal closes it for good. */
function ScopedOrders({
  scope,
  scopeKey,
  ready,
}: {
  scope: QuickEditScope;
  scopeKey: string;
  ready: boolean;
}) {
  const queryClient = useQueryClient();
  const { workspaceId, userId } = scope;
  // Removes every private row, detail and payment history this visit could still show; leaves the visit latch alone.
  const retirePrivateCaches = useCallback(() => {
    queryClient.removeQueries({ queryKey: ['orders', 'list', workspaceId, scopeKey] });
    for (const kind of ['detail', 'payment-history']) {
      queryClient.removeQueries({ queryKey: ['orders', kind, workspaceId, userId] });
    }
  }, [queryClient, workspaceId, userId, scopeKey]);
  const visit = useOrderAccessVisit(() => {
    retirePrivateCaches();
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  // Nothing private outlives a readiness outage or this visit itself.
  useLayoutEffect(() => {
    if (!ready) retirePrivateCaches();
  }, [ready, retirePrivateCaches]);
  useLayoutEffect(() => retirePrivateCaches, [retirePrivateCaches]);
  // The latch outlives a readiness outage, but rows, search text, menus and detail never do.
  if (!ready) return <LoadingOrders />;
  if (visit.refused) return <OrdersAccessRefusal />;
  return <WorkspaceOrdersContent {...scope} scopeKey={scopeKey} visit={visit} />;
}

/** A refusal is not an empty list or a retryable failure. */
function OrdersAccessRefusal() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">
        Order access changed. Reopen the workspace and try again.
      </Text>
    </View>
  );
}

/** One live list scope; never renders cached rows when an actual read is refused. */
function WorkspaceOrdersContent({
  userId,
  workspaceId,
  permissions,
  scopeKey,
  visit,
}: QuickEditScope & { scopeKey: string; visit: OrderAccessVisit }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<OrderStatus>();
  const [queue, setQueue] = useState<OrderQueue>();
  const [draft, setDraft] = useState('');
  const [submitted, setSubmitted] = useState<string>();
  const [selected, setSelected] = useState<string>();
  // A local counter invalidates row callbacks on explicit filtering without putting search text in React keys.
  const [listRevision, setListRevision] = useState(0);
  const canSearchCustomer = permissions.includes('inbox.read');
  const parsed = orderSearchTextSchema.safeParse(draft);
  const invalid = draft.trim().length > 0 && !parsed.success;
  const exactNumber =
    submitted && ORDER_NUMBER_PATTERN.test(submitted.toUpperCase())
      ? submitted.toUpperCase()
      : undefined;
  const search = exactNumber ? undefined : submitted;
  const query = useOrderList(
    scopeKey,
    workspaceId,
    { limit: 25, status, ...queue?.filters, orderNumber: exactNumber },
    !selected,
    visit,
    search
  );
  /** The detail reports no status, so it only refreshes permissions; its own screen already fails closed. */
  function refreshWorkspaces() {
    if (visit.isCurrent()) void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }
  /** Opens a detail only while this authorization visit is live. */
  function openOrder(orderId: string) {
    if (visit.isCurrent()) setSelected(orderId);
  }
  // Fail closed in the render that sees a real refusal, before the visit latch has re-rendered.
  if (visit.refused || isOrderReadRefusal(query.error)) return <OrdersAccessRefusal />;
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];
  if (selected)
    return (
      <OrderDetailScreen
        workspace={{ userId, workspaceId, permissions }}
        orderId={selected}
        onAccessLost={refreshWorkspaces}
        onBack={() => {
          if (!visit.isCurrent()) return;
          setSelected(undefined);
          void query.refetch();
        }}
      />
    );
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      <Text accessibilityRole="header" variant="title">
        Orders
      </Text>
      <Text className="mb-4 text-muted-foreground">Track your orders and payments.</Text>
      <View className="mb-3 gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel="Search orders"
          placeholder={
            canSearchCustomer ? 'Order, product, SKU, name or phone' : 'Order, product or SKU'
          }
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          maxLength={128}
          value={draft}
          onChangeText={setDraft}
          invalid={invalid}
          className="lg:flex-1"
        />
        <Button
          label="Find order"
          disabled={invalid}
          onPress={() => {
            setListRevision((revision) => revision + 1);
            setSubmitted(parsed.success ? parsed.data : undefined);
          }}
        />
        <Button
          label="Clear search"
          variant="secondary"
          onPress={() => {
            setListRevision((revision) => revision + 1);
            setDraft('');
            setSubmitted(undefined);
          }}
        />
      </View>
      {invalid ? (
        <Text accessibilityRole="alert" className="mb-2 text-destructive">
          Enter at least three letters or digits.
        </Text>
      ) : null}
      <Text className="mb-2 text-muted-foreground">Quick queues and filters</Text>
      <ScrollView
        horizontal
        className="mb-3 grow-0"
        contentContainerClassName="gap-2"
        showsHorizontalScrollIndicator={false}
      >
        {ORDER_QUEUES.map((option) => (
          <Pressable
            key={option.label}
            accessibilityRole="button"
            accessibilityState={{ selected: queue === option }}
            onPress={() => {
              setListRevision((revision) => revision + 1);
              setStatus(undefined);
              setQueue(queue === option ? undefined : option);
            }}
            className={`min-h-10 justify-center rounded-full border border-border px-3 ${queue === option ? 'bg-accent' : 'bg-card'}`}
          >
            <Text>{option.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View className="mb-3 flex-row flex-wrap gap-2">
        {[undefined, ...ORDER_STATUSES].map((value) => (
          <Pressable
            key={value ?? 'all'}
            accessibilityRole="button"
            accessibilityState={{ selected: !queue && status === value }}
            onPress={() => {
              setListRevision((revision) => revision + 1);
              setQueue(undefined);
              setStatus(value);
            }}
            className={`min-h-10 justify-center rounded-full border border-border px-3 ${!queue && status === value ? 'bg-accent' : 'bg-card'}`}
          >
            <Text>{value ? formatOrderStatus(value) : 'All'}</Text>
          </Pressable>
        ))}
      </View>
      {query.isError ? (
        <View className="gap-3 rounded-lg border border-border bg-card p-4">
          <Text accessibilityRole="alert">Could not load orders.</Text>
          <Button label="Try again" onPress={() => void query.refetch()} />
        </View>
      ) : query.isPending ? (
        <Text>Loading orders…</Text>
      ) : (
        <FlatList
          key={listRevision}
          data={orders}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <OrderRow
              order={item}
              scope={{ userId, workspaceId, permissions }}
              onOpen={openOrder}
            />
          )}
          contentContainerClassName="pb-24"
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          ListEmptyComponent={
            <View className="gap-2 rounded-lg border border-border bg-card p-4">
              <Text variant="title">
                {submitted || status || queue ? 'No matching orders' : 'No orders yet'}
              </Text>
              <Text className="text-muted-foreground">
                {submitted || status || queue
                  ? 'Try a different search, status or queue.'
                  : 'Orders will appear here when they are recorded.'}
              </Text>
            </View>
          }
          ListFooterComponent={
            query.hasNextPage ? (
              <Button
                label="Load more orders"
                variant="secondary"
                loading={query.isFetchingNextPage}
                onPress={() => void query.fetchNextPage()}
              />
            ) : null
          }
        />
      )}
    </View>
  );
}

/** Placeholder while the session, workspace selection or transport is not yet ready. */
function LoadingOrders() {
  return (
    <View className="p-4">
      <Text>Loading orders…</Text>
    </View>
  );
}

/** Uses a session-, client-, workspace- and permission-bound visit; no private read starts or survives without them. */
export function OrdersScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, error } = authClient.useSession();
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const ready = !isPending && !error && isSelectionReady;
  if (!data?.user.id || !data.session?.id || !selectedWorkspace) return <LoadingOrders />;
  const { id: workspaceId, permissions } = selectedWorkspace;
  if (!permissions.includes('orders.read')) {
    return ready ? (
      <View className="p-4">
        <Text accessibilityRole="alert">You do not have access to orders in this workspace.</Text>
      </View>
    ) : (
      <LoadingOrders />
    );
  }
  const scopeKey = JSON.stringify([
    data.user.id,
    data.session.id,
    revision,
    workspaceId,
    [...permissions].sort(),
  ]);
  return (
    <ScopedOrders
      key={scopeKey}
      scope={{ userId: data.user.id, workspaceId, permissions }}
      scopeKey={scopeKey}
      ready={ready}
    />
  );
}
