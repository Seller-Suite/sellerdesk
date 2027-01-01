import {
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  orderSearchTextSchema,
  type OrderStatus,
} from '@repo/contracts';
import {
  ApiClientProvider,
  ApiError,
  createScopedApiClient,
  useApiClient,
  type ApiClient,
} from '@repo/api-client';
import { createOrderLedgerRecovery, OrderDirectoryOpeningProvider } from '@repo/orders';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, Pressable, ScrollView, View } from 'react-native';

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
  memberId,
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
  memberId: string;
  ready: boolean;
  opening: string | null;
  isAuthorityCurrent: () => boolean;
  authorityError: unknown;
  connectionUnavailable: boolean;
  retryAuthority: () => void;
  headerAction?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const client = useApiClient();
  const { workspaceId, userId } = scope;
  const cacheScope = scopeKey;
  // This registry contains only volatile form/pending-key state for the confirmed visit.
  // The private detail/rows are unrendered on any admission gap.
  const [recovery] = useState(createOrderLedgerRecovery);
  const retirePrivateCaches = useCallback(() => {
    const listKey = ['orders', 'list', workspaceId, cacheScope];
    void queryClient.cancelQueries({ queryKey: listKey });
    queryClient.removeQueries({ queryKey: listKey });
    for (const kind of ['detail', 'payment-history', 'return-position']) {
      const key = ['orders', kind, workspaceId, userId];
      void queryClient.cancelQueries({ queryKey: key });
      queryClient.removeQueries({ queryKey: key });
    }
  }, [queryClient, workspaceId, userId, cacheScope]);
  const visit = useOrderAccessVisit(() => {
    retirePrivateCaches();
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  // A new request generation cannot reuse the prior private query cache. Commit the
  // purge first, including a batched focus/connection ABA, before showing detail again.
  const [committedOpening, setCommittedOpening] = useState<string | null>(null);
  useLayoutEffect(() => {
    retirePrivateCaches();
    // The external private cache is purged before the replacement opening can render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCommittedOpening(opening);
    return retirePrivateCaches;
  }, [opening, retirePrivateCaches]);
  const scopedClient = useMemo(
    () =>
      opening
        ? createScopedApiClient(client, () => visit.isCurrent() && isAuthorityCurrent())
        : null,
    // The exact opening owns the transport predicate captured in this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, opening, visit.isCurrent]
  );
  const refused = visit.refused || isOrderReadRefusal(authorityError);
  const active = Boolean(
    ready &&
    !refused &&
    opening &&
    committedOpening === opening &&
    scopedClient &&
    isAuthorityCurrent()
  );
  const fallback = !ready ? (
    <LoadingOrders />
  ) : refused ? (
    <OrdersAccessRefusal />
  ) : (
    <OrdersAdmissionUnavailable
      ready={ready}
      error={authorityError}
      connectionUnavailable={connectionUnavailable}
      retry={retryAuthority}
    />
  );
  // Do not remount the visit's stateful owner on a focus/network opening. It renders
  // no private children while unavailable, and its list transport is closed synchronously.
  return (
    <WorkspaceOrdersContent
      {...scope}
      scopeKey={cacheScope}
      memberId={memberId}
      opening={active ? opening : null}
      scopedClient={active ? scopedClient : null}
      fallback={fallback}
      recovery={recovery}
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

/** Back retires the exact detail lease before a render, including its settled invoice snapshot. */
function createDetailLease() {
  let value: number | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    set(next: number | null) {
      if (value === next) return;
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** One stable confirmed visit; private children exist only inside an admitted read opening. */
function WorkspaceOrdersContent({
  userId,
  workspaceId,
  permissions,
  scopeKey,
  memberId,
  opening,
  scopedClient,
  fallback,
  recovery,
  visit,
  isAuthorityCurrent,
  headerAction,
}: QuickEditScope & {
  scopeKey: string;
  memberId: string;
  opening: string | null;
  scopedClient: ApiClient | null;
  fallback: ReactNode;
  recovery: ReturnType<typeof createOrderLedgerRecovery>;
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
  const [selected, setSelected] = useState<{ orderId: string; lease: number }>();
  const nextDetailLease = useRef(0);
  const [detailLease] = useState(createDetailLease);
  const latestListLease = useRef(0);
  const [listLease, setListLease] = useState(0);
  function retireListLease() {
    latestListLease.current++;
    setListLease(latestListLease.current);
  }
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
      opening !== null &&
      scopedClient !== null &&
      isMounted() &&
      visit.isCurrent() &&
      isAuthorityCurrent() &&
      latestFilterGeneration.current === generation
    );
  }
  /** A callback retained by a retired instance, visit or filter must not act or dispatch a read. */
  function isListLiveFor(generation: number) {
    return (
      isLiveFor(generation) &&
      detailLease.getSnapshot() === null &&
      latestListLease.current === listLease
    );
  }
  function isLive() {
    return isListLiveFor(filterGeneration);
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
    opening !== null && !selected,
    visit,
    isListLiveFor,
    filterGeneration,
    search,
    { opening: opening ? JSON.stringify([opening, listLease]) : null, client: scopedClient }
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
    if (isLiveFor(filterGeneration) && detailLease.getSnapshot() === selected?.lease)
      void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }
  /** Opens a detail only while this instance and its authorization visit are live. */
  function openOrder(orderId: string) {
    if (!isLive()) return;
    const lease = ++nextDetailLease.current;
    detailLease.set(lease);
    retireListLease();
    setSelected({ orderId, lease });
  }
  /** Refetches only for a live instance; a retained callback dispatches no GET. */
  function refetchOrders() {
    if (isLive()) void query.refetch();
  }
  // No private DOM is retained while authority is unavailable. State and the volatile
  // payment recovery store survive only within this exact stable visit.
  if (!opening || !scopedClient || !isAuthorityCurrent()) return fallback;
  if (visit.refused || isOrderReadRefusal(query.error)) return <OrdersAccessRefusal />;
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];
  if (selected) {
    const exactDetail = () =>
      isLiveFor(filterGeneration) && detailLease.getSnapshot() === selected.lease;
    return (
      <DirectoryOrderDetail
        key={JSON.stringify([opening, selected.lease])}
        client={scopedClient}
        scope={{ userId, workspaceId, permissions }}
        memberId={memberId}
        recovery={recovery}
        orderId={selected.orderId}
        isCurrent={exactDetail}
        subscribe={detailLease.subscribe}
        sameVisit={() => isMounted() && visit.isCurrent()}
        onReadRefusal={(status) => {
          if (status === 401 || status === 403) visit.refuse();
        }}
        onAccessLost={refreshWorkspaces}
        onBack={() => {
          if (!exactDetail()) return;
          detailLease.set(null);
          retireListLease();
          setSelected(undefined);
        }}
      />
    );
  }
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

/** A detail lease retires before Back commits, including while native credentials are pending. */
function DirectoryOrderDetail({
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
}) {
  const rootClient = useApiClient();
  const target = { ...scope, orderId };
  // This lease component is keyed by the exact opening; the first predicate is immutable.
  const [directoryCurrent] = useState(() => isCurrent);
  const [stableSameVisit] = useState(() => sameVisit);
  const [privateCurrent] = useState(
    () => () => directoryCurrent() && recovery.refusal(target) === null
  );
  const [detailClient] = useState(() => createScopedApiClient(client, privateCurrent));
  if (!detailClient) return <LoadingOrders />;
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
          onAccessLost={onAccessLost}
          onBack={onBack}
        />
      </OrderDirectoryOpeningProvider>
    </ApiClientProvider>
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

/** The waiting/refusal presentation is neutral and never contains a retained order. */
function OrdersAdmissionUnavailable({
  ready,
  error,
  connectionUnavailable,
  retry,
}: {
  ready: boolean;
  error: unknown;
  connectionUnavailable: boolean;
  retry: () => void;
}) {
  if (ready && error) {
    if (isOrderReadRefusal(error)) return <OrdersAccessRefusal />;
    return (
      <View className="gap-3 p-4">
        <Text accessibilityRole="alert">Could not verify order access.</Text>
        {error instanceof TypeError ||
        (error instanceof ApiError && (error.status === 429 || error.status >= 500)) ? (
          <Button label="Try again" onPress={retry} />
        ) : null}
      </View>
    );
  }
  return <LoadingOrders connectionUnavailable={connectionUnavailable} />;
}

/** A stable session/workspace/member visit owns local nonpersistent form state;
 * an independent short-lived opening gates every private render and request. */
export function OrdersScreen({ headerAction }: { headerAction?: ReactNode } = {}) {
  const { selectedWorkspace } = useWorkspaceContext();
  const admission = useOrderDirectoryAdmission();
  if (admission.scope && admission.scopeKey && admission.memberId) {
    return (
      <ScopedOrders
        key={admission.scopeKey}
        scope={admission.scope}
        scopeKey={admission.scopeKey}
        memberId={admission.memberId}
        ready={admission.ready}
        opening={admission.opening}
        isAuthorityCurrent={admission.isCurrent}
        authorityError={admission.error}
        connectionUnavailable={admission.connectionUnavailable}
        retryAuthority={admission.retry}
        headerAction={headerAction}
      />
    );
  }
  if (
    admission.ready &&
    selectedWorkspace &&
    !selectedWorkspace.permissions.includes('orders.read')
  ) {
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">You do not have access to orders in this workspace.</Text>
      </View>
    );
  }
  return (
    <OrdersAdmissionUnavailable
      ready={admission.ready}
      error={admission.error}
      connectionUnavailable={admission.connectionUnavailable}
      retry={admission.retry}
    />
  );
}
