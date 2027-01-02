import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';

import { isPrivateReadRefusal, usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import {
  CUSTOMER_DIRECTORY_QUERY_KEY,
  CUSTOMER_MESSAGES,
  CUSTOMER_TWO_PANE_MIN_WIDTH,
} from './constants';
import { CustomerDetailPanel } from './customerDetailPanel';
import type { CustomerDirectoryFeaturesHost } from './customerDirectoryFeaturesHost';
import { CustomerInfoNotice } from './customerNotice';
import { CustomerResults } from './customerResults';
import { CustomerSearchForm } from './customerSearchForm';
import { useCurrentRenderCheck, useCustomerDetail, useCustomerList } from './hooks';
import { canOpenRecentOrders, resolveRecentOrderHref } from './recentOrderOpen';
import type {
  CustomerDetail,
  CustomerDirectoryReader,
  CustomerDirectoryScope,
  CustomerOrderNavigator,
} from './types';
import {
  canReadCustomerDirectory,
  classifyCustomerFailure,
  customerScopeKey,
  createCustomerDirectoryFeatureActor,
  type CustomerDirectoryFeatureActor,
  focusCustomerTarget,
  mergeCustomerPages,
} from './utils';

type Props = {
  /** The coherent session, client, workspace and permissions; null when any of them is absent. */
  scope: CustomerDirectoryScope | null;
  /** False while the session or the workspace selection is pending, refetching or errored: nothing may be read. */
  ready: boolean;
  reader: CustomerDirectoryReader;
  /** Called once per visit when the server refuses a read, so the caller can refresh the current authorization. */
  onAccessLost?: () => void;
  /** Opens the existing order detail route for a recent order; absent means recent orders stay read-only text. */
  navigateToOrder?: CustomerOrderNavigator;
  /** False while another screen is on top of this one (an opened order); it becomes true again on return. */
  screenFocused?: boolean;
  /** Native route supplies its committed focus transition generation. */
  screenFocusGeneration?: number;
  /** Answers at dispatch whether the captured focus generation is still live. */
  isScreenFocused?: (generation: number | undefined) => boolean;
  FeatureHost?: typeof CustomerDirectoryFeaturesHost;
  featureConnection?: CapabilityConnectionProof;
  isErasureVisitCurrent?: () => boolean;
};

/** The loading card shown while the session or the workspace selection cannot yet be trusted. */
function CustomerLoading() {
  return (
    <View className="p-4">
      <Text accessibilityRole="progressbar" accessibilityLiveRegion="polite">
        {CUSTOMER_MESSAGES.loading}
      </Text>
    </View>
  );
}

/** The refusal card; it is a plain notice with no cache side effects. */
function CustomerRefusalNotice() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">{CUSTOMER_MESSAGES.forbidden}</Text>
    </View>
  );
}

/** Removes every cached customer read, so a later remount cannot flash data read under authorization now lost. */
function usePurgeCustomerReads() {
  const queryClient = useQueryClient();
  useEffect(() => {
    queryClient.removeQueries({ queryKey: [CUSTOMER_DIRECTORY_QUERY_KEY] });
  }, [queryClient]);
}

/** The refusal shown in place of the whole directory once no read is mounted; it also purges cached reads. */
function CustomerAccessRefused() {
  usePurgeCustomerReads();
  return <CustomerRefusalNotice />;
}

/** Signed-out or no-workspace notice; it purges cached customer reads for the same reason a refusal does. */
function CustomerSignedOut() {
  usePurgeCustomerReads();
  return (
    <View className="p-4">
      <CustomerInfoNotice message={CUSTOMER_MESSAGES.signedOut} />
    </View>
  );
}

/** Search, selection, list and detail state for one visit; remounting resets all of it and drops its cached reads. */
function CustomerDirectoryReads({
  scope,
  ready,
  reader,
  visit,
  navigateToOrder,
  screenFocused,
  screenFocusGeneration,
  isScreenFocused,
  FeatureHost,
  featureConnection,
  isErasureVisitCurrent,
  featureActor,
}: {
  scope: CustomerDirectoryScope;
  ready: boolean;
  reader: CustomerDirectoryReader;
  visit: PrivateReadVisit;
  navigateToOrder?: CustomerOrderNavigator;
  screenFocused: boolean;
  screenFocusGeneration?: number;
  isScreenFocused?: (generation: number | undefined) => boolean;
  FeatureHost?: typeof CustomerDirectoryFeaturesHost;
  featureConnection?: CapabilityConnectionProof;
  isErasureVisitCurrent?: () => boolean;
  featureActor: CustomerDirectoryFeatureActor;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Counts each time a profile is opened, so every opening gets its own erasure impact review and reads.
  const [opening, setOpening] = useState(0);
  const profileSerial = useRef(0);
  type FeatureReload = { serial: number; pending: boolean };
  const featureReload = useRef<FeatureReload | null>(null);
  const [reloadState, setReloadState] = useState<FeatureReload | null>(null);
  /** Retire the previous profile synchronously, before a held callback can use its feature proof. */
  function advanceProfile() {
    profileSerial.current += 1;
    if (featureReload.current) {
      featureReload.current = null;
      setReloadState(null);
    }
    setOpening(profileSerial.current);
  }
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null);
  const [returnOrder, setReturnOrder] = useState<{
    orderId: string;
    generation: number | undefined;
  } | null>(null);
  // The order opened from this profile, latched synchronously so a second press cannot stack another detail screen.
  const openedOrder = useRef<{
    orderId: string;
    customerId: string;
    opening: number;
    generation: number | undefined;
  } | null>(null);
  const wasFocused = useRef(screenFocused);
  const headingRef = useRef<View>(null);
  const [visitKey] = useState(() => customerScopeKey(scope));
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const twoPane = width >= CUSTOMER_TWO_PANE_MIN_WIDTH;
  const list = useCustomerList(scope, reader, search, visit);
  const detail = useCustomerDetail(scope, reader, selectedId, visit);
  const accessLost =
    visit.refused || isPrivateReadRefusal(list.error) || isPrivateReadRefusal(detail.error);
  const isCurrent = useCurrentRenderCheck(visit, accessLost);
  const isVisitCurrent = visit.isCurrent;
  const featureProfileCurrent = useCallback(() => {
    if (
      selectedId === null ||
      !isVisitCurrent() ||
      profileSerial.current !== opening ||
      featureReload.current !== null ||
      openedOrder.current !== null ||
      !screenFocused ||
      !(isScreenFocused?.(screenFocusGeneration) ?? true)
    )
      return false;
    const state = queryClient.getQueryState<CustomerDetail>([...visitKey, 'detail', selectedId]);
    return (
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      !state.isInvalidated &&
      state.data === detail.data &&
      state.data?.customerId === selectedId
    );
  }, [
    selectedId,
    isVisitCurrent,
    opening,
    screenFocused,
    isScreenFocused,
    screenFocusGeneration,
    queryClient,
    visitKey,
    detail.data,
  ]);

  /** A new write opening waits for both actual canonical route reads. The ref closes the
   * previous opening synchronously, and an earlier reload cannot release a later one. */
  function reloadSelectedFeatures(retry: FeatureReload | null = null) {
    if (
      selectedId === null ||
      (retry
        ? featureReload.current !== retry ||
          retry.pending ||
          !isCurrent() ||
          profileSerial.current !== opening ||
          !screenFocused ||
          !(isScreenFocused?.(screenFocusGeneration) ?? true)
        : !featureProfileCurrent())
    )
      return;
    advanceProfile();
    const token: FeatureReload = { serial: profileSerial.current, pending: true };
    featureReload.current = token;
    setReloadState(token);
    function finish(success: boolean) {
      if (
        featureReload.current !== token ||
        profileSerial.current !== token.serial ||
        !isVisitCurrent()
      )
        return;
      const next = success ? null : { serial: token.serial, pending: false };
      featureReload.current = next;
      setReloadState(next);
    }
    void Promise.all([detail.refetch(), list.refetch()]).then(
      ([detailResult, listResult]) => {
        const detailState = queryClient.getQueryState<CustomerDetail>([
          ...visitKey,
          'detail',
          selectedId,
        ]);
        const listState = queryClient.getQueryState([...visitKey, 'list', search]);
        finish(
          Boolean(
            detailResult.isSuccess &&
            listResult.isSuccess &&
            detailState?.status === 'success' &&
            detailState.fetchStatus === 'idle' &&
            !detailState.isInvalidated &&
            detailState.data === detailResult.data &&
            detailState.data?.customerId === selectedId &&
            listState?.status === 'success' &&
            listState.fetchStatus === 'idle' &&
            !listState.isInvalidated &&
            listState.data === listResult.data
          )
        );
      },
      () => finish(false)
    );
  }

  // The route's epoch records even a batched blur/refocus that never commits an unfocused render.
  // Standalone callers without a navigator epoch retain their committed boolean transition behavior.
  useEffect(() => {
    const opened = openedOrder.current;
    const returned =
      screenFocused &&
      (screenFocusGeneration === undefined
        ? !wasFocused.current
        : opened !== null &&
          opened.generation !== undefined &&
          screenFocusGeneration > opened.generation);
    wasFocused.current = screenFocused;
    if (!returned || opened === null || !(isScreenFocused?.(screenFocusGeneration) ?? true)) return;
    openedOrder.current = null;
    if (isCurrent() && opened.customerId === selectedId && opened.opening === opening)
      setReturnOrder({ orderId: opened.orderId, generation: screenFocusGeneration });
  }, [screenFocused, screenFocusGeneration, isScreenFocused, isCurrent, selectedId, opening]);

  // Nothing read for this visit outlives it, even when a retired query settles after the view is gone.
  useLayoutEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey: visitKey });
      queryClient.removeQueries({ queryKey: visitKey });
    },
    [queryClient, visitKey]
  );

  /** Applies a new search (or null for the full list) and drops any selection from the previous results. */
  const applySearch = (nextSearch: string | null) => {
    if (!isCurrent()) return;
    openedOrder.current = null;
    setReturnOrder(null);
    advanceProfile();
    setSelectedId(null);
    setReturnFocusId(null);
    setSearch(nextSearch);
  };

  /** Focuses the returning row, or the page heading when a virtualized list has not mounted it, then clears the request. */
  const focusReturnTarget = useCallback((row: unknown) => {
    focusCustomerTarget(row ?? headingRef.current, CUSTOMER_MESSAGES.listShown);
    setReturnFocusId(null);
  }, []);

  /** Clears the order focus request once the profile has taken it. */
  const finishOrderFocusReturn = useCallback(() => {
    setReturnOrder((current) => (current === returnOrder ? null : current));
  }, [returnOrder]);

  /** Opens one of the selected profile's recent orders on the existing order route, after every current-visit check. */
  const openRecentOrder = (orderId: string) => {
    if (
      !navigateToOrder ||
      openedOrder.current !== null ||
      selectedId === null ||
      profileSerial.current !== opening ||
      !isCurrent()
    )
      return;
    // Selection and cache retirement can occur before the next React commit. Do not rely
    // on the previously rendered observer's success or selected customer alone.
    const currentDetail = queryClient.getQueryState<CustomerDetail>([
      ...visitKey,
      'detail',
      selectedId,
    ]);
    if (
      currentDetail?.status !== 'success' ||
      currentDetail.fetchStatus !== 'idle' ||
      currentDetail.isInvalidated ||
      currentDetail.data !== detail.data
    )
      return;
    const href = resolveRecentOrderHref({
      orderId,
      scope,
      selectedId,
      detail,
      isCurrent,
      screenFocused: screenFocused && (isScreenFocused?.(screenFocusGeneration) ?? true),
    });
    if (!href) return;
    openedOrder.current = {
      orderId,
      customerId: selectedId,
      opening,
      generation: screenFocusGeneration,
    };
    try {
      navigateToOrder(href);
    } catch (error) {
      openedOrder.current = null;
      throw error;
    }
  };

  // Any server refusal, even a late one on a later page, a retired search or a profile, replaces everything loaded.
  if (accessLost) return <CustomerRefusalNotice />;

  const listFailure = list.isError ? classifyCustomerFailure(list.error) : null;
  const detailFailure = detail.isError ? classifyCustomerFailure(detail.error) : null;
  const showList = twoPane || selectedId === null;
  const showDetail = selectedId !== null;
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      <View ref={headingRef} tabIndex={-1} testID="customerListHeading" className="mb-3">
        <Text accessibilityRole="header" variant="title">
          Customers
        </Text>
      </View>
      <View className="min-h-0 flex-1 gap-4 lg:flex-row">
        {showList ? (
          <View className="min-h-0 flex-1 lg:max-w-md">
            <CustomerSearchForm
              draft={searchDraft}
              onDraftChange={setSearchDraft}
              onSubmit={applySearch}
              onClear={() => applySearch(null)}
            />
            <CustomerResults
              searched={search !== null}
              pending={list.isPending}
              failure={listFailure}
              items={mergeCustomerPages(list.data?.pages ?? [])}
              hasMore={list.hasNextPage}
              loadingMore={list.isFetchingNextPage}
              selectedId={selectedId}
              returnFocusId={returnFocusId}
              onReturnFocus={focusReturnTarget}
              onRetry={() => {
                if (isCurrent()) void list.refetch();
              }}
              onLoadMore={() => {
                if (isCurrent() && !list.isFetching) void list.fetchNextPage();
              }}
              onSelect={(customerId) => {
                if (!isCurrent()) return;
                advanceProfile();
                openedOrder.current = null;
                setReturnOrder(null);
                setReturnFocusId(null);
                setSelectedId(customerId);
              }}
            />
          </View>
        ) : null}
        {showDetail ? (
          <ScrollView className="min-h-0 flex-1">
            <CustomerDetailPanel
              pending={detail.isPending}
              failure={detailFailure}
              customer={detail.data}
              showTags={
                !(
                  FeatureHost &&
                  scope.permissions.includes('customers.write') &&
                  (Platform.OS === 'web' || featureConnection !== undefined)
                )
              }
              focusOnOpen={!twoPane}
              onRetry={() => {
                if (isCurrent()) void detail.refetch();
              }}
              onBack={() => {
                if (!isCurrent()) return;
                openedOrder.current = null;
                setReturnOrder(null);
                setReturnFocusId(selectedId);
                advanceProfile();
                setSelectedId(null);
              }}
              onOpenOrder={
                navigateToOrder && canOpenRecentOrders(scope.permissions)
                  ? openRecentOrder
                  : undefined
              }
              returnFocusOrderId={
                screenFocused && returnOrder?.generation === screenFocusGeneration
                  ? returnOrder?.orderId
                  : null
              }
              canReturnOrderFocus={() =>
                isCurrent() && screenFocused && (isScreenFocused?.(screenFocusGeneration) ?? true)
              }
              onOrderFocusReturned={finishOrderFocusReturn}
            />
            {reloadState && selectedId !== null && screenFocused ? (
              <View className="gap-2">
                {reloadState.pending ? (
                  <Text accessibilityRole="progressbar">Refreshing customer details…</Text>
                ) : (
                  <>
                    <Text>Customer details could not be refreshed.</Text>
                    <Button
                      label="Retry customer details refresh"
                      onPress={() => reloadSelectedFeatures(reloadState)}
                    />
                  </>
                )}
              </View>
            ) : null}
            {/* Counts belong only to a profile that loaded for the selected customer and is not being re-read. */}
            {selectedId !== null &&
            detail.isSuccess &&
            !detail.isFetching &&
            !reloadState &&
            detail.data.customerId === selectedId ? (
              <>
                {FeatureHost && screenFocused ? (
                  <FeatureHost
                    key={JSON.stringify([opening, screenFocusGeneration])}
                    scope={scope}
                    customerId={selectedId}
                    isProfileCurrent={featureProfileCurrent}
                    visit={visit}
                    actorBinding={featureActor}
                    connectionOverride={featureConnection}
                    isErasureVisitCurrent={isErasureVisitCurrent}
                    onReloadProfile={() => reloadSelectedFeatures()}
                  />
                ) : null}
              </>
            ) : null}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Owns the refusal latch for one authenticated visit. A refusal sticks until the visit identity changes (a different
 * user, session, client, workspace or permission set remounts this component); while the session or workspace
 * selection is not ready the reads are unmounted but the latch is kept.
 */
function ScopedCustomerDirectory({
  scope,
  ready,
  reader,
  onAccessLost,
  navigateToOrder,
  screenFocused,
  screenFocusGeneration,
  isScreenFocused,
  FeatureHost,
  featureConnection,
  isErasureVisitCurrent,
}: Props & { scope: CustomerDirectoryScope; screenFocused: boolean }) {
  const visit = usePrivateReadVisit(onAccessLost);
  const [featureActor] = useState(createCustomerDirectoryFeatureActor);
  if (!ready) return <CustomerLoading />;
  if (visit.refused) return <CustomerAccessRefused />;
  return (
    <CustomerDirectoryReads
      scope={scope}
      ready={ready}
      reader={reader}
      visit={visit}
      navigateToOrder={navigateToOrder}
      screenFocused={screenFocused}
      screenFocusGeneration={screenFocusGeneration}
      isScreenFocused={isScreenFocused}
      FeatureHost={FeatureHost}
      featureConnection={featureConnection}
      isErasureVisitCurrent={isErasureVisitCurrent}
      featureActor={featureActor}
    />
  );
}

/** Fails closed: not ready, no session or workspace, or no permission renders a notice and reads nothing. */
export function CustomerDirectoryScreen({
  scope,
  ready,
  reader,
  onAccessLost,
  navigateToOrder,
  screenFocused = true,
  screenFocusGeneration,
  isScreenFocused,
  FeatureHost,
  featureConnection,
  isErasureVisitCurrent,
}: Props) {
  if (!scope) return ready ? <CustomerSignedOut /> : <CustomerLoading />;
  if (!canReadCustomerDirectory(scope.permissions))
    return ready ? <CustomerAccessRefused /> : <CustomerLoading />;
  return (
    <ScopedCustomerDirectory
      key={JSON.stringify(customerScopeKey(scope))}
      scope={scope}
      ready={ready}
      reader={reader}
      onAccessLost={onAccessLost}
      navigateToOrder={navigateToOrder}
      screenFocused={screenFocused}
      screenFocusGeneration={screenFocusGeneration}
      isScreenFocused={isScreenFocused}
      FeatureHost={FeatureHost}
      featureConnection={featureConnection}
      isErasureVisitCurrent={isErasureVisitCurrent}
    />
  );
}
