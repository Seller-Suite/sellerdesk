import { createScopedApiClient, getStockHistory, type ApiClient } from '@repo/api-client';
import type { Permission, StockHistoryAccess, StockHistoryItem } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, View } from 'react-native';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import { INVENTORY_HISTORY_QUERY_ROOT } from './constants';
import {
  StockHistoryDateFilter,
  isWithinStockHistoryWindow,
  type StockHistoryWindow,
} from './stockHistoryDateFilter';

const HISTORY_PAGE_SIZE = 25;
const HISTORY_MAX_PAGES = 20;

const KIND_LABELS: Record<StockHistoryItem['kind'], string> = {
  reserve: 'Reserved',
  release: 'Released',
  deduct: 'Deducted',
  restock: 'Restocked',
  adjustment: 'Manual adjustment',
};

// Optional field authorization is workspace-wide for one authorization visit. React Query commits an
// entire infinite refresh atomically; a later page failure must not discard an earlier page's
// successfully observed narrower policy. Retain only the three booleans, never row data.
function createHistoryAccessStore() {
  let access: StockHistoryAccess = { order: true, actor: true, note: true };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => access,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    narrow(next: StockHistoryAccess) {
      const narrowed = {
        order: access.order && next.order,
        actor: access.actor && next.actor,
        note: access.note && next.note,
      };
      if (
        narrowed.order === access.order &&
        narrowed.actor === access.actor &&
        narrowed.note === access.note
      )
        return;
      access = narrowed;
      for (const listener of listeners) listener();
    },
  };
}

// The visit callback is stable until the session/client/workspace/permission identity retires.
// Weak keys avoid retaining a completed visit, including its listeners or cached policy.
const historyAccessByVisit = new WeakMap<
  PrivateReadVisit['isCurrent'],
  ReturnType<typeof createHistoryAccessStore>
>();
function historyAccessFor(visit: PrivateReadVisit) {
  let store = historyAccessByVisit.get(visit.isCurrent);
  if (!store) {
    store = createHistoryAccessStore();
    historyAccessByVisit.set(visit.isCurrent, store);
  }
  return store;
}

function signed(value: number) {
  return value > 0 ? `+${value}` : String(value);
}

/** Displays one ledger movement and exact signed deltas, never an invented before/after stock balance. */
function HistoryRow({ item, access }: { item: StockHistoryItem; access: StockHistoryAccess }) {
  return (
    <View className="mb-3 gap-2 rounded-lg border border-border bg-card p-3">
      <Text variant="title">{item.variant.productName}</Text>
      {item.variant.variantLabel ? <Text>{item.variant.variantLabel}</Text> : null}
      {item.variant.sku ? <Text>SKU: {item.variant.sku}</Text> : null}
      <Text>
        {KIND_LABELS[item.kind]} · {new Date(item.occurredAt).toLocaleString('en-IN')}
      </Text>
      <View className="flex-row flex-wrap gap-3">
        <Text>On hand change: {signed(item.onHandDelta)}</Text>
        <Text>Reserved change: {signed(item.reservedDelta)}</Text>
        <Text>Available change: {signed(item.availableDelta)}</Text>
      </View>
      {access.order && item.order ? <Text>Order: {item.order.orderNumber}</Text> : null}
      {access.actor && item.actor ? <Text>Recorded by: {item.actor.displayName}</Text> : null}
      {access.note && item.note ? <Text>Note: {item.note}</Text> : null}
    </View>
  );
}

/** The parent remounts this view for each authorization scope; it also latches any denied read. */
export function StockHistory({
  client,
  workspaceId,
  variantId,
  scopeKey,
  permissions,
  authorizationVisit,
  isReadCurrent,
  onBack,
}: {
  client: ApiClient;
  workspaceId: string;
  variantId?: string;
  scopeKey: string;
  permissions: readonly Permission[];
  authorizationVisit: PrivateReadVisit;
  /** Exact read opening supplied by the actual Inventory host or a guarded linked caller. */
  isReadCurrent?: () => boolean;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const instance = useId();
  const accessStore = historyAccessFor(authorizationVisit);
  const observedAccess = useSyncExternalStore(
    accessStore.subscribe,
    accessStore.getSnapshot,
    accessStore.getSnapshot
  );
  // The applied window belongs to this view only; changing it starts a new query with no cursor.
  const [dateWindow, setDateWindow] = useState<StockHistoryWindow>({});
  const latestDate = useRef(0);
  const [dateGeneration, setDateGeneration] = useState(0);
  const { from, to } = dateWindow;
  const queryKey = useMemo(
    () => [
      INVENTORY_HISTORY_QUERY_ROOT,
      scopeKey,
      instance,
      variantId ?? null,
      from ?? null,
      to ?? null,
      ...(isReadCurrent ? [dateGeneration] : []),
    ],
    [scopeKey, instance, variantId, from, to, isReadCurrent, dateGeneration]
  );
  const query = useInfiniteQuery({
    queryKey,
    enabled: !authorizationVisit.refused,
    ...(isReadCurrent ? { networkMode: 'always' as const } : {}),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const live = () =>
          !signal.aborted &&
          authorizationVisit.isCurrent() &&
          (!isReadCurrent || (isReadCurrent() && latestDate.current === dateGeneration));
        if (isReadCurrent && !live()) throw new Error('Stock history read retired.');
        const transport = isReadCurrent ? createScopedApiClient(client, live) : client;
        if (!transport) throw new Error('Stock history read unavailable.');
        const page = await getStockHistory(
          transport,
          workspaceId,
          { limit: HISTORY_PAGE_SIZE, variantId, from, to, cursor: pageParam },
          { signal }
        );
        if (isReadCurrent && !live()) throw new Error('Stock history read retired.');
        // The returned rows must belong to the chosen variant as well as the server-verified workspace.
        if (
          variantId &&
          page.items.some((row) => row.variant.id.toLowerCase() !== variantId.toLowerCase())
        )
          throw new Error('Unexpected stock history page.');
        // Rows must also lie inside the half-open window this query asked for.
        if (page.items.some((row) => !isWithinStockHistoryWindow(row.occurredAt, { from, to })))
          throw new Error('Unexpected stock history page.');
        // Narrow on each validated page even if a later page fails or this history view retires.
        // A retired authorization identity cannot affect the current visit.
        if (authorizationVisit.isCurrent()) accessStore.narrow(page.access);
        return page;
      } catch (error) {
        if (isPrivateReadRefusal(error)) authorizationVisit.refuse();
        throw error;
      }
    },
    getNextPageParam: (page, _pages, _param, params) =>
      page.nextCursor && (!isReadCurrent || !params.includes(page.nextCursor))
        ? page.nextCursor
        : undefined,
    gcTime: 0,
    retry: false,
  });
  const accessLost = authorizationVisit.refused || isPrivateReadRefusal(query.error);
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  useLayoutEffect(() => {
    if (!accessLost) return;
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.removeQueries({ queryKey, exact: true });
  }, [accessLost, queryClient, queryKey]);
  useLayoutEffect(
    () => () => {
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, queryKey]
  );
  const isCurrent = () =>
    authorizationVisit.isCurrent() &&
    !accessLost &&
    registration.current === renderToken &&
    (!isReadCurrent || (isReadCurrent() && latestDate.current === dateGeneration));
  const pages = query.data?.pages ?? [];
  // A newly redacted page must also redact previously loaded pages. The current route permission
  // set may narrow, never widen, the permissions reported by every returned page.
  const access: StockHistoryAccess = {
    order:
      permissions.includes('orders.read') &&
      observedAccess.order &&
      pages.every((page) => page.access.order),
    actor:
      permissions.includes('members.view') &&
      observedAccess.actor &&
      pages.every((page) => page.access.actor),
    note:
      permissions.includes('products.write') &&
      observedAccess.note &&
      pages.every((page) => page.access.note),
  };
  const rows = useMemo(() => {
    const byId = new Map<string, StockHistoryItem>();
    for (const page of query.data?.pages ?? []) for (const row of page.items) byId.set(row.id, row);
    return [...byId.values()];
  }, [query.data]);
  const limited = query.hasNextPage && pages.length >= HISTORY_MAX_PAGES;
  const retry = () => {
    if (isCurrent()) void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch());
  };
  if (isReadCurrent && !isReadCurrent()) return null;
  if (accessLost)
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">
          You do not have access to inventory in this workspace.
        </Text>
      </View>
    );
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      <FlatList
        className="min-h-0 flex-1"
        accessibilityLabel="Stock movements"
        data={rows}
        extraData={access}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <HistoryRow item={item} access={access} />}
        contentContainerClassName="pb-24"
        ListHeaderComponent={
          <View className="mb-3 gap-3">
            <View className="items-start">
              <Button
                variant="secondary"
                label="Back to inventory"
                onPress={() => {
                  if (isCurrent()) onBack();
                }}
              />
            </View>
            <Text accessibilityRole="header" variant="title">
              Stock history
            </Text>
            <Text className="text-muted-foreground">
              {variantId
                ? 'Movements for the selected variant.'
                : 'Movements for all variants in this workspace.'}
            </Text>
            <StockHistoryDateFilter
              onApply={(nextWindow) => {
                if (!isCurrent()) return;
                if (isReadCurrent) {
                  if (nextWindow.from === from && nextWindow.to === to) return;
                  // Retire prior date-bound callbacks and a held credential before the new window commits.
                  setDateGeneration(++latestDate.current);
                }
                setDateWindow(nextWindow);
              }}
            />
            <Text className="text-muted-foreground">
              Recorded stock changes only. Before and after balances are not available.
            </Text>
            {query.isPending ? <Text>Loading stock history…</Text> : null}
            {query.isError ? (
              <View className="gap-2">
                <Text accessibilityRole="alert">
                  {query.isFetchNextPageError
                    ? 'Could not load more movements.'
                    : query.data
                      ? 'Could not refresh history. Showing last loaded movements.'
                      : 'Could not load stock history.'}
                </Text>
                <Button label="Try again" disabled={query.isFetching} onPress={retry} />
              </View>
            ) : null}
            {query.data ? (
              <View className="items-start">
                <Button
                  label="Refresh history"
                  variant="secondary"
                  disabled={query.isFetching}
                  onPress={() => {
                    if (isCurrent()) void query.refetch();
                  }}
                />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          query.data && !query.isError ? (
            <Text>
              {query.hasNextPage
                ? 'No movements in loaded pages.'
                : from || to
                  ? 'No recorded stock movements in this date range.'
                  : 'No recorded stock movements.'}
            </Text>
          ) : null
        }
        ListFooterComponent={
          limited ? (
            <Text>
              {variantId
                ? 'Stopped at the loaded history limit. More movements may exist.'
                : 'Stopped at the loaded history limit. Narrow the dates or select a variant in inventory to narrow the results.'}
            </Text>
          ) : query.hasNextPage && !query.isError ? (
            <Button
              label={query.isFetchingNextPage ? 'Loading more movements…' : 'Load more movements'}
              disabled={query.isFetching}
              onPress={() => {
                if (isCurrent() && !query.isFetching && !query.isError) void query.fetchNextPage();
              }}
            />
          ) : null
        }
      />
    </View>
  );
}
