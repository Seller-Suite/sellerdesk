import {
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  orderSearchTextSchema,
  type OrderStatus,
} from '@repo/contracts';
import { ApiError, useApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Pressable, ScrollView, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { ORDER_QUEUES, type OrderQueue } from './constants';
import { useMountedGate, useOrderAccessVisit, useOrderList, type OrderAccessVisit } from './hooks';
import { GuardedOrderDetail } from './orderDetailHost';
import { OrdersSearch } from './ordersSearch/ordersSearch';
import { useOrderDirectoryAdmission } from './orderDirectory/admission';
import type { QuickEditScope } from './quickEdit/types';
import { formatOrderStatus, isOrderReadRefusal } from './utils';
import {
  OrderDirectoryHeader,
  OrderDirectoryRow,
  useOrderDirectoryWide,
} from './orderDirectory/orderDirectoryPresentation';

/** One authorization visit per session, client, workspace and permission set; one real refusal closes it for good. */
function ScopedOrders({
  scope,
  scopeKey,
  ready,
  opening,
  isAuthorityCurrent,
  authorityError,
  connectionUnavailable,
  retryAuthority,
  headerAction,
}: {
  scope: QuickEditScope;
  scopeKey: string;
  ready: boolean;
  opening: string | null;
  isAuthorityCurrent: () => boolean;
  authorityError: unknown;
  connectionUnavailable: boolean;
  retryAuthority: () => void;
  headerAction?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { workspaceId, userId } = scope;
  const cacheScope = JSON.stringify([scopeKey, opening]);
  // Removes every private row, detail and payment history this visit could still show; leaves the visit latch alone.
  const retirePrivateCaches = useCallback(() => {
    queryClient.removeQueries({ queryKey: ['orders', 'list', workspaceId, cacheScope] });
    for (const kind of ['detail', 'payment-history']) {
      queryClient.removeQueries({ queryKey: ['orders', kind, workspaceId, userId] });
    }
  }, [queryClient, workspaceId, userId, cacheScope]);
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
  if (visit.refused || isOrderReadRefusal(authorityError)) return <OrdersAccessRefusal />;
  if (ready && authorityError && !opening) {
    return (
      <View className="gap-3 p-4">
        <Text accessibilityRole="alert">Could not verify order access.</Text>
        {authorityError instanceof TypeError ||
        (authorityError instanceof ApiError &&
          (authorityError.status === 429 || authorityError.status >= 500)) ? (
          <Button label="Try again" onPress={retryAuthority} />
        ) : null}
      </View>
    );
  }
  if (!opening) return <LoadingOrders connectionUnavailable={connectionUnavailable} />;
  return (
    <WorkspaceOrdersContent
      {...scope}
      key={opening}
      scopeKey={cacheScope}
      isAuthorityCurrent={isAuthorityCurrent}
      visit={visit}
      headerAction={headerAction}
    />
  );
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
  isAuthorityCurrent,
  headerAction,
}: QuickEditScope & {
  scopeKey: string;
  visit: OrderAccessVisit;
  isAuthorityCurrent: () => boolean;
  headerAction?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const isMounted = useMountedGate();
  const wideDirectory = useOrderDirectoryWide();
  const [status, setStatus] = useState<OrderStatus>();
  const [queue, setQueue] = useState<OrderQueue>();
  const [draft, setDraft] = useState('');
  const [submitted, setSubmitted] = useState<string>();
  const [selected, setSelected] = useState<string>();
  // Monotonic applied-filter generation: written synchronously at every actual filter change, never reused, so
  // a callback or read bound to an earlier filter can never become current again, even if the filter returns.
  const latestFilterGeneration = useRef(0);
  const [filterGeneration, setFilterGeneration] = useState(0);
  // The newest draft, written synchronously, so a submit never acts on a draft an earlier render captured.
  const latestDraft = useRef('');
  // The newest input generation, written synchronously, against the generation each render committed.
  const latestInputGeneration = useRef(0);
  const [inputGeneration, setInputGeneration] = useState(0);
  const canSearchCustomer = permissions.includes('inbox.read');
  const parsed = orderSearchTextSchema.safeParse(draft);
  const invalid = draft.trim().length > 0 && !parsed.success;
  const exactNumber =
    submitted && ORDER_NUMBER_PATTERN.test(submitted.toUpperCase())
      ? submitted.toUpperCase()
      : undefined;
  const search = exactNumber ? undefined : submitted;
  /** True while this instance and visit are live and the given generation is still the newest applied filter. */
  function isLiveFor(generation: number) {
    return (
      isMounted() &&
      visit.isCurrent() &&
      isAuthorityCurrent() &&
      latestFilterGeneration.current === generation
    );
  }
  /** A callback retained by a retired instance, visit or filter must not act or dispatch a read. */
  function isLive() {
    return isLiveFor(filterGeneration);
  }
  /** Moves the filter generation on at once, retiring every callback and read of an earlier filter. */
  function advanceFilter() {
    latestFilterGeneration.current += 1;
    setFilterGeneration(latestFilterGeneration.current);
  }
  /** True only for a handler from the render that committed the newest draft, submit or clear. */
  function isCurrentInput() {
    return isLive() && inputGeneration === latestInputGeneration.current;
  }
  /** Moves the input generation on, so every handler of an earlier render retires before it can rerender. */
  function advanceInput() {
    latestInputGeneration.current += 1;
    setInputGeneration(latestInputGeneration.current);
  }
  const query = useOrderList(
    scopeKey,
    workspaceId,
    { limit: 25, status, ...queue?.filters, orderNumber: exactNumber },
    !selected,
    visit,
    isLiveFor,
    filterGeneration,
    search
  );
  /** Records a typed draft at once, before any rerender, and retires handlers that captured the old one. */
  function changeDraft(text: string) {
    if (!isLive()) return;
    latestDraft.current = text;
    advanceInput();
    setDraft(text);
  }
  /** Runs the one explicit search for the newest draft, from the keyboard or the Find button, at most once per draft. */
  function submitSearch() {
    if (!isCurrentInput()) return;
    const latest = orderSearchTextSchema.safeParse(latestDraft.current);
    if (!latest.success) return;
    advanceInput();
    if (latest.data === submitted) return;
    advanceFilter();
    setSubmitted(latest.data);
  }
  /** Empties the search and returns to the unsearched list, only from the render that shows the newest draft. */
  function clearSearch() {
    if (!isCurrentInput()) return;
    latestDraft.current = '';
    advanceInput();
    setDraft('');
    if (submitted === undefined) return;
    advanceFilter();
    setSubmitted(undefined);
  }
  /** The detail reports no status, so it only refreshes permissions; its own screen already fails closed. */
  function refreshWorkspaces() {
    if (isLive()) void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }
  /** Opens a detail only while this instance and its authorization visit are live. */
  function openOrder(orderId: string) {
    if (isLive()) setSelected(orderId);
  }
  /** Refetches only for a live instance; a retained callback dispatches no GET. */
  function refetchOrders() {
    if (isLive()) void query.refetch();
  }
  // Fail closed in the render that sees a real refusal, before the visit latch has re-rendered.
  if (visit.refused || isOrderReadRefusal(query.error)) return <OrdersAccessRefusal />;
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];
  if (selected)
    return (
      <GuardedOrderDetail
        scope={{ userId, workspaceId, permissions }}
        orderId={selected}
        isLive={isLive}
        onAccessLost={refreshWorkspaces}
        onBack={() => {
          if (!isLive()) return;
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
      {headerAction}
      <OrdersSearch
        draft={draft}
        invalid={invalid}
        canSearchCustomer={canSearchCustomer}
        onDraftChange={changeDraft}
        onSubmit={submitSearch}
        onClear={clearSearch}
      />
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
              if (!isLive()) return;
              advanceFilter();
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
              if (!isLive() || (!queue && status === value)) return;
              advanceFilter();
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
          <Button label="Try again" onPress={refetchOrders} />
        </View>
      ) : query.isPending ? (
        <Text>Loading orders…</Text>
      ) : (
        <FlatList
          key={filterGeneration}
          data={orders}
          keyExtractor={(item) => item.id}
          ListHeaderComponent={wideDirectory && orders.length > 0 ? <OrderDirectoryHeader /> : null}
          renderItem={({ item }) => (
            <OrderDirectoryRow
              wide={wideDirectory}
              order={item}
              scope={{ userId, workspaceId, permissions }}
              onOpen={openOrder}
            />
          )}
          contentContainerClassName="pb-24"
          refreshing={query.isRefetching}
          onRefresh={refetchOrders}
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
                onPress={() => {
                  if (isLive()) void query.fetchNextPage();
                }}
              />
            ) : null
          }
        />
      )}
    </View>
  );
}

/** Placeholder while the session, workspace selection or transport is not yet ready. */
function LoadingOrders({
  connectionUnavailable = false,
}: { connectionUnavailable?: boolean } = {}) {
  return (
    <View className="p-4">
      <Text>Loading orders…</Text>
      {connectionUnavailable ? (
        <Text accessibilityLiveRegion="polite">
          Waiting for a connection to verify order access.
        </Text>
      ) : null}
    </View>
  );
}

/** Uses a session-, client-, workspace- and permission-bound visit; no private read starts or survives without them. */
export function OrdersScreen({ headerAction }: { headerAction?: ReactNode } = {}) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const admission = useOrderDirectoryAdmission();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  // Rows are shown only for a settled, coherent session: no revalidation in flight and one user on both records.
  const ready =
    admission.ready &&
    !isPending &&
    !isRefetching &&
    !error &&
    isSelectionReady &&
    Boolean(data?.user?.id) &&
    data?.session?.userId === data?.user?.id;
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
      opening={admission.opening}
      isAuthorityCurrent={admission.isCurrent}
      authorityError={admission.error}
      connectionUnavailable={admission.connectionUnavailable}
      retryAuthority={admission.retry}
      headerAction={headerAction}
    />
  );
}
