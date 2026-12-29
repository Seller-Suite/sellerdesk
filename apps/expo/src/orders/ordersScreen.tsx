import {
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  orderSearchTextSchema,
  type OrderListItem,
  type Permission,
  type OrderStatus,
} from '@repo/contracts';
import { OrderDetailScreen } from '@repo/orders';
import { Button, Text, TextInput } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FlatList, Pressable, ScrollView, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { ORDER_QUEUES, type OrderQueue } from './constants';
import { useOrderList } from './hooks';
import { formatOrderMoney, formatOrderStatus } from './utils';

/** Displays the order status and commerce totals without customer personal information. */
function OrderRow({ order, onPress }: { order: OrderListItem; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open order ${order.orderNumber}`}
      onPress={onPress}
      className="mb-3 gap-2 rounded-lg border border-border bg-card p-4 active:opacity-80"
    >
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text variant="title">{order.orderNumber}</Text>
        <Text>{formatOrderMoney(order.currency, order.totalMinor)}</Text>
      </View>
      <Text>
        {formatOrderStatus(order.status)} · {formatOrderStatus(order.paymentStatus)} ·{' '}
        {formatOrderStatus(order.fulfilmentStatus)}
      </Text>
      {order.returnStatus !== 'none' ? (
        <Text>Return: {formatOrderStatus(order.returnStatus)}</Text>
      ) : null}
      <Text className="text-muted-foreground">
        {order.unitCount} units · Remaining{' '}
        {formatOrderMoney(order.currency, order.payment.remainingMinor)}
      </Text>
    </Pressable>
  );
}

/** Remounts for each user/workspace, resetting search, pages and detail selection. */
function WorkspaceOrders({
  userId,
  workspaceId,
  permissions,
}: {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<OrderStatus>();
  const [queue, setQueue] = useState<OrderQueue>();
  const [draft, setDraft] = useState('');
  const [submitted, setSubmitted] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const canSearchCustomer = permissions.includes('inbox.read');
  const parsed = orderSearchTextSchema.safeParse(draft);
  const invalid = draft.trim().length > 0 && !parsed.success;
  const exactNumber =
    submitted && ORDER_NUMBER_PATTERN.test(submitted.toUpperCase())
      ? submitted.toUpperCase()
      : undefined;
  const search = exactNumber ? undefined : submitted;
  const query = useOrderList(
    userId,
    workspaceId,
    permissions,
    { limit: 25, status, ...queue?.filters, orderNumber: exactNumber },
    !selected,
    search
  );
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];
  if (selected)
    return (
      <OrderDetailScreen
        workspace={{ userId, workspaceId, permissions }}
        orderId={selected}
        onAccessLost={() => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY })}
        onBack={() => {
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
          onPress={() => setSubmitted(parsed.success ? parsed.data : undefined)}
        />
        <Button
          label="Clear search"
          variant="secondary"
          onPress={() => {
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
          data={orders}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <OrderRow order={item} onPress={() => setSelected(item.id)} />}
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

/** Uses the shell's active workspace and signed-in user; no fetch starts before both are ready. */
export function OrdersScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data } = authClient.useSession();
  if (!isSelectionReady || !data?.user.id || !selectedWorkspace) {
    return (
      <View className="p-4">
        <Text>Loading orders…</Text>
      </View>
    );
  }
  if (!selectedWorkspace.permissions.includes('orders.read')) {
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">You do not have access to orders in this workspace.</Text>
      </View>
    );
  }
  return (
    <WorkspaceOrders
      key={`${data.user.id}:${selectedWorkspace.id}:${[...selectedWorkspace.permissions].sort().join(',')}`}
      userId={data.user.id}
      workspaceId={selectedWorkspace.id}
      permissions={selectedWorkspace.permissions}
    />
  );
}
