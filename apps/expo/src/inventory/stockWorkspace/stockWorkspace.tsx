import { BottomSheet, Button, Segmented, Text, useScreenSize } from '@repo/ui';
import {
  createScopedApiClient,
  listCatalogVariants,
  useApiClient,
  type ApiClient,
} from '@repo/api-client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  isPrivateReadRefusal,
  usePrivateReadVisit,
  type PrivateReadVisit,
} from '@/providers/usePrivateReadVisit';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { INVENTORY_HISTORY_QUERY_ROOT, STOCK_WORKSPACE_QUERY_ROOT } from '../constants';
import { isInventorySessionCoherent } from '../utils';
import { StockAdjustmentMount } from '../stockAdjustmentMount/stockAdjustmentMount';
import type { StockAdjustmentHost } from '../stockAdjustmentMount/types';
import { createStockAdjustmentOpenId } from '../stockAdjustmentMount/utils';

import { MAX_LOADED_STOCK_VARIANTS, MAX_STOCK_PAGES, STOCK_FILTERS } from './constants';
import { StockSearchBar } from './stockSearchBar';
import { StockSummary } from './stockSummary';
import { StockVariantDetail } from './stockVariantDetail';
import { StockVariantList } from './stockVariantList';
import type { StockFilter, StockVariant, StockWorkspaceActions } from './types';
import { filterStockVariants, resolveSelectedVariant, summarizeLoadedStock } from './utils';

type ReadAuthority = { client: ApiClient; isCurrent: () => boolean; scopeKey: string };
type Scope = {
  scopeKey: string;
  workspaceId: string;
  canAdjust: boolean;
  client: ApiClient;
  readAuthority?: ReadAuthority;
};
type Adjustment = StockAdjustmentHost & {
  userId: string;
  sessionId: string;
  permissions: readonly string[];
};
type Opening = { openId: string; variantId: string };

/** Picks the empty-state wording from what is actually applied, never implying a workspace total. */
function describeEmptyList(
  search: string,
  filter: StockFilter,
  hasMore: boolean,
  limitReached: boolean
) {
  if (filter !== 'all' && hasMore)
    return {
      title: 'No loaded variants match this filter',
      message: limitReached
        ? 'Search by name or SKU to narrow the results.'
        : 'Load more variants to check further.',
    };
  if (filter !== 'all')
    return { title: 'No variants match this filter', message: 'Try a different filter.' };
  if (search) return { title: 'No matching variants', message: 'Try a different name or SKU.' };
  return { title: 'No active variants', message: 'Active product variants will appear here.' };
}

/** Stock-state filter over loaded rows only. */
function StockFilterBar({
  filter,
  onFilter,
}: {
  filter: StockFilter;
  onFilter: (value: StockFilter) => void;
}) {
  return (
    <ScrollView horizontal className="mb-3 flex-grow-0" contentContainerClassName="min-w-full">
      <View className="min-w-[390px] flex-1">
        <Segmented
          accessibilityLabel="Filter loaded variants"
          items={STOCK_FILTERS}
          value={filter}
          onChange={(key) => {
            const option = STOCK_FILTERS.find((item) => item.key === key);
            if (option) onFilter(option.key);
          }}
        />
      </View>
    </ScrollView>
  );
}

/** Remounted per user and workspace, so search, filter, selection and in-flight reads never cross tenants. */
function ScopedStockWorkspace({
  scopeKey,
  workspaceId,
  canAdjust,
  client,
  actions,
  adjustment,
  readAuthority,
  authorizationVisit: visit,
}: Scope & {
  actions?: StockWorkspaceActions;
  adjustment?: Adjustment;
  authorizationVisit: PrivateReadVisit;
}) {
  const [search, setSearch] = useState('');
  const latestSearch = useRef(0);
  const [searchGeneration, setSearchGeneration] = useState(0);
  const [searchDraft, setSearchDraft] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const [opening, setOpening] = useState<Opening>();
  const isWide = useScreenSize() === 'laptop';
  const { bottom: bottomInset } = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const instance = useId();
  const queryKey = useMemo(
    () => [
      STOCK_WORKSPACE_QUERY_ROOT,
      scopeKey,
      instance,
      search,
      ...(readAuthority ? [searchGeneration] : []),
    ],
    [scopeKey, instance, search, readAuthority, searchGeneration]
  );
  const query = useInfiniteQuery({
    queryKey,
    enabled: !visit.refused,
    ...(readAuthority ? { networkMode: 'always' as const } : {}),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const live = () =>
          !signal.aborted &&
          visit.isCurrent() &&
          (!readAuthority ||
            (readAuthority.isCurrent() && latestSearch.current === searchGeneration));
        if (readAuthority && !live()) throw new Error('Stock read retired.');
        const transport = readAuthority
          ? createScopedApiClient(readAuthority.client, live)
          : client;
        if (!transport) throw new Error('Stock read unavailable.');
        const page = await listCatalogVariants(
          transport,
          workspaceId,
          { limit: 25, q: search || undefined, cursor: pageParam },
          { signal }
        );
        if (readAuthority && !live()) throw new Error('Stock read retired.');
        return page;
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    getNextPageParam: (page) => page.cursor ?? undefined,
    gcTime: 0,
    retry: false,
  });
  const accessLost = visit.refused || isPrivateReadRefusal(query.error);
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  useLayoutEffect(() => {
    if (accessLost) {
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    }
  }, [accessLost, queryClient, queryKey]);
  useLayoutEffect(
    () => () => {
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, queryKey]
  );
  /** A retained native callback must belong to the latest mounted and authorized render. */
  const isCurrent = () =>
    visit.isCurrent() &&
    !accessLost &&
    (readAuthority?.isCurrent() ?? true) &&
    registration.current === renderToken;
  const latestRefresh = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    latestRefresh.current = () => {
      if (!visit.isCurrent() || accessLost || !(readAuthority?.isCurrent() ?? true)) return;
      void queryClient.invalidateQueries({ queryKey: [STOCK_WORKSPACE_QUERY_ROOT, scopeKey] });
      void queryClient.invalidateQueries({ queryKey: [INVENTORY_HISTORY_QUERY_ROOT, scopeKey] });
    };
  });
  const latestRead = useRef<(variantId: string) => Promise<StockVariant | undefined>>(
    async () => undefined
  );
  useLayoutEffect(() => {
    latestRead.current = async (variantId) => {
      if (!visit.isCurrent() || accessLost || !(readAuthority?.isCurrent() ?? true))
        return undefined;
      const result = await query.refetch();
      if (
        !visit.isCurrent() ||
        !(readAuthority?.isCurrent() ?? true) ||
        result.isError ||
        !result.data
      )
        return undefined;
      return result.data.pages.flatMap((page) => page.items).find(({ id }) => id === variantId);
    };
  });
  /** Re-reads authoritative stock for one variant; undefined when the read fails, access is lost or the variant is gone. */
  const readFreshVariant = useCallback((variantId: string) => latestRead.current(variantId), []);
  /** Re-reads stock and history after a confirmed movement or a closed attempt of uncertain outcome; uses the latest render, not a retained closure. */
  const refreshStockViews = useCallback(() => latestRefresh.current(), []);

  const loaded = useMemo(() => {
    const byId = new Map<string, StockVariant>();
    for (const page of query.data?.pages ?? [])
      for (const variant of page.items) byId.set(variant.id, variant);
    return [...byId.values()];
  }, [query.data]);
  const visible = useMemo(() => filterStockVariants(loaded, filter), [loaded, filter]);
  const summary = useMemo(() => summarizeLoadedStock(loaded), [loaded]);
  const selected = resolveSelectedVariant(visible, selectedId);

  // Drops a selection whose variant left the current results, so it cannot reappear later.
  if (selectedId && !selected) setSelectedId(undefined);

  const hasMore = query.hasNextPage;
  const limitReached =
    hasMore &&
    (loaded.length >= MAX_LOADED_STOCK_VARIANTS ||
      (query.data?.pages.length ?? 0) >= MAX_STOCK_PAGES);
  /** Retries a current non-access error without resurrecting stale rows. */
  const retry = () => {
    if (isCurrent()) void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch());
  };

  /** Shared native pull and explicit web refresh; an already running fetch must not be replaced. */
  const refresh = () => {
    if (isCurrent() && !query.isFetching && !queryClient.isFetching({ queryKey, exact: true }))
      void query.refetch();
  };

  /** A new search is a new result set: the old selection must not survive it. */
  const applySearch = (value: string) => {
    if (!isCurrent()) return;
    if (readAuthority && value !== search) {
      // Retire the previous request before the applied search commits, including a held cookie.
      registration.current = undefined;
      setSearchGeneration(++latestSearch.current);
    } else if (readAuthority && selectedId) registration.current = undefined;
    setSelectedId(undefined);
    setSearch(value);
  };
  /** A new filter changes which rows are visible, so selection is reset with it. */
  const applyFilter = (value: StockFilter) => {
    if (!isCurrent()) return;
    if (readAuthority && (value !== filter || selectedId)) registration.current = undefined;
    setSelectedId(undefined);
    setFilter(value);
  };

  const empty = describeEmptyList(search, filter, hasMore, Boolean(limitReached));
  const canUseActions = !query.isError && !query.isFetching;
  function canOpenHistory() {
    if (!isCurrent()) return false;
    if (!readAuthority) return true;
    const cached = queryClient.getQueryState(queryKey);
    return (
      cached?.status === 'success' &&
      cached.fetchStatus === 'idle' &&
      !cached.isInvalidated &&
      cached.data === query.data &&
      latestSearch.current === searchGeneration
    );
  }
  /** Opens one guarded adjustment attempt for the selected variant; the openId is never reused. */
  const openAdjustment = () => {
    if (selected && isCurrent())
      setOpening({ openId: createStockAdjustmentOpenId(), variantId: selected.id });
  };
  const detail = selected ? (
    <StockVariantDetail
      variant={selected}
      actions={{
        onAdjustStock:
          canUseActions && canAdjust && adjustment
            ? openAdjustment
            : canUseActions && canAdjust && actions?.onAdjustStock
              ? () => {
                  if (isCurrent()) actions.onAdjustStock?.(selected);
                }
              : undefined,
        onViewHistory:
          canUseActions && actions?.onViewHistory
            ? () => {
                if (canOpenHistory()) actions.onViewHistory?.(selected);
              }
            : undefined,
      }}
    />
  ) : null;

  if (readAuthority && !readAuthority.isCurrent()) return null;
  if (accessLost) return <StockAccessDenied />;

  const controls = (
    <>
      <Text accessibilityRole="header" variant="title" className="mb-3">
        Inventory
      </Text>
      {query.data ? <StockSummary summary={summary} hasMore={Boolean(hasMore)} /> : null}
      <StockSearchBar
        draft={searchDraft}
        onDraftChange={(value) => {
          if (isCurrent()) setSearchDraft(value);
        }}
        onSearch={applySearch}
      />
      <StockFilterBar filter={filter} onFilter={applyFilter} />
      <View className="mb-3 items-start">
        <Button
          label="Refresh inventory"
          variant="secondary"
          disabled={query.isFetching}
          onPress={refresh}
        />
      </View>
    </>
  );
  const errorNotice = query.isError ? (
    <View className="mb-2 gap-2 rounded-lg border border-border bg-card p-3">
      <Text accessibilityRole="alert">
        {!query.data
          ? 'Could not load inventory.'
          : query.isFetchNextPageError
            ? 'Could not load more variants.'
            : 'Could not refresh inventory. Showing the last loaded stock.'}
      </Text>
      <Button label="Try again" onPress={retry} />
    </View>
  ) : null;
  // The narrow controls share the single virtualized scroll surface with rows and pagination.
  // Keep this list and its element header mounted during loading/errors so search draft and focus
  // are not discarded by query transitions.
  const results = (
    <StockVariantList
      variants={visible}
      selectedId={selected?.id}
      wide={isWide}
      header={!isWide ? controls : undefined}
      notice={query.data ? errorNotice : undefined}
      emptyContent={
        query.isPending ? (
          <Text accessibilityRole="text">Loading inventory…</Text>
        ) : !query.data && query.isError ? (
          errorNotice
        ) : undefined
      }
      refreshing={query.isRefetching}
      canLoadMore={Boolean(hasMore) && !limitReached && !query.isError}
      loadingMore={query.isFetchingNextPage}
      limitReached={limitReached}
      emptyTitle={empty.title}
      emptyMessage={empty.message}
      onSelect={(variant) => {
        if (!isCurrent() || !visible.includes(variant)) return;
        if (readAuthority && selectedId !== variant.id) registration.current = undefined;
        setSelectedId(variant.id);
      }}
      onRefresh={refresh}
      onLoadMore={() => {
        if (isCurrent() && hasMore && !limitReached && !query.isFetching && !query.isError)
          void query.fetchNextPage();
      }}
    />
  );

  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      {isWide ? controls : null}
      <View className="min-h-0 flex-1 gap-4 lg:flex-row">
        <View className="min-h-0 flex-1 lg:flex-[3]">{results}</View>
        {isWide ? (
          <ScrollView
            accessibilityLabel="Variant details"
            className="min-h-0 flex-1 rounded-lg border border-border bg-card"
            contentContainerClassName="p-4"
          >
            {detail ?? (
              <Text className="text-muted-foreground">
                Select a variant to see its stock details.
              </Text>
            )}
          </ScrollView>
        ) : null}
      </View>
      {isWide ? null : (
        <BottomSheet
          bottomInset={bottomInset}
          isOpen={Boolean(selected) && !opening}
          onClose={() => {
            if (isCurrent()) {
              if (readAuthority && selectedId) registration.current = undefined;
              setSelectedId(undefined);
            }
          }}
          title="Variant stock details"
        >
          {detail}
        </BottomSheet>
      )}
      {adjustment && opening ? (
        <StockAdjustmentMount
          owner={adjustment.owner}
          connection={adjustment.connection}
          isHostCurrent={isCurrent}
          onViewHistory={
            actions?.onViewHistory
              ? (variantId) => {
                  const variant = loaded.find((candidate) => candidate.id === variantId);
                  if (!isCurrent() || !variant) return;
                  setOpening(undefined);
                  actions.onViewHistory?.(variant);
                }
              : undefined
          }
          openId={opening.openId}
          variantId={opening.variantId}
          variant={loaded.find((candidate) => candidate.id === opening.variantId)}
          readFreshVariant={readFreshVariant}
          client={client}
          userId={adjustment.userId}
          sessionId={adjustment.sessionId}
          workspaceId={workspaceId}
          permissions={adjustment.permissions}
          onClose={({ refresh }) => {
            setOpening(undefined);
            if (refresh) refreshStockViews();
          }}
          onAccessRefused={visit.refuse}
          onConfirmed={refreshStockViews}
        />
      ) : null}
    </View>
  );
}

function StockAccessDenied() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">You do not have access to inventory in this workspace.</Text>
    </View>
  );
}

function LoadingInventory() {
  return (
    <View className="p-4">
      <Text>Loading inventory…</Text>
    </View>
  );
}

/** Keep the visit while retained identity is revalidated; unmount private stock state and queries. */
function StockVisitWorkspace({
  ready,
  onAccessLost,
  authorizationVisit,
  ...scope
}: Scope & {
  ready: boolean;
  actions?: StockWorkspaceActions;
  adjustment?: Adjustment;
  onAccessLost?: () => void;
  authorizationVisit?: PrivateReadVisit;
}) {
  const localVisit = usePrivateReadVisit(onAccessLost);
  const visit = authorizationVisit ?? localVisit;
  if (!ready || (scope.readAuthority && !scope.readAuthority.isCurrent()))
    return <LoadingInventory />;
  if (visit.refused) return <StockAccessDenied />;
  return <ScopedStockWorkspace {...scope} authorizationVisit={visit} />;
}

/** Stock list and detail; requires a session, an active workspace and products.read. Writes exist only when `adjustment` is supplied. */
export function StockWorkspace({
  actions,
  adjustment,
  onAccessLost,
  authorizationVisit,
  readAuthority,
}: {
  actions?: StockWorkspaceActions;
  /** The actual Inventory route supplies a scoped read client and exact view proof. */
  readAuthority?: ReadAuthority;
  /** Enables the guarded Adjust stock flow; the screen owns the coordinator for this authenticated scope. */
  adjustment?: StockAdjustmentHost;
  onAccessLost?: () => void;
  authorizationVisit?: PrivateReadVisit;
}) {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const { data } = session;
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const ready = isInventorySessionCoherent(session) && isSelectionReady;
  if (!data?.user.id || !data.session?.id || !selectedWorkspace) return <LoadingInventory />;
  if (!selectedWorkspace.permissions.includes('products.read'))
    return ready ? <StockAccessDenied /> : <LoadingInventory />;
  const scopeKey =
    readAuthority?.scopeKey ??
    JSON.stringify([
      data.user.id,
      data.session.id,
      revision,
      selectedWorkspace.id,
      [...selectedWorkspace.permissions].sort(),
    ]);
  return (
    <StockVisitWorkspace
      key={scopeKey}
      ready={ready}
      scopeKey={scopeKey}
      client={client}
      readAuthority={readAuthority}
      workspaceId={selectedWorkspace.id}
      canAdjust={selectedWorkspace.permissions.includes('products.write')}
      actions={actions}
      adjustment={
        adjustment && {
          owner: adjustment.owner,
          connection: adjustment.connection,
          userId: data.user.id,
          sessionId: data.session.id,
          permissions: selectedWorkspace.permissions,
        }
      }
      onAccessLost={onAccessLost}
      authorizationVisit={authorizationVisit}
    />
  );
}
