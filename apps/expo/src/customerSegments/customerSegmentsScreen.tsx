import { Button, Text } from '@repo/ui';
import { onlineManager, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';

import {
  segmentIdentity,
  segmentLatchFor,
  useSegmentReadVisit,
  useSegmentRefusal,
  type SegmentLatch,
} from './access';

import {
  CUSTOMER_SEGMENT_MESSAGES,
  CUSTOMER_SEGMENT_QUERY_KEY,
  CUSTOMER_SEGMENT_TWO_PANE_MIN_WIDTH,
} from './constants';
import {
  useCurrentRenderCheck,
  useSegmentMembers,
  useSegmentTags,
  type SegmentReadVisit,
} from './hooks';
import { SegmentInfoNotice } from './segmentNotice';
import { SegmentMemberList } from './segmentMemberList';
import { SegmentSearchForm } from './segmentSearchForm';
import { SegmentTagList } from './segmentTagList';
import type {
  CustomerSegmentFilterGuard,
  CustomerSegmentReader,
  CustomerSegmentScope,
} from './types';
import {
  canReadCustomerSegments,
  classifySegmentFailure,
  customerSegmentScopeKey,
  formatSegmentCount,
  mergeSegmentMemberPages,
  mergeSegmentTagPages,
} from './utils';

type Props = {
  /** The coherent session, client, workspace and permissions; null when any of them is absent. */
  scope: CustomerSegmentScope | null;
  /** False while the session or the workspace selection is pending, refetching or errored: nothing may be read. */
  ready: boolean;
  reader: CustomerSegmentReader;
  /** Exact current host proof: absence is unavailable, never a default-true native assumption. */
  access?: {
    isCurrent: () => boolean;
    epoch: number;
    latch?: SegmentLatch;
    onOpeningLost?: () => void;
  };
  /** Called once per visit when the server refuses a read, so the caller can refresh the current authorization. */
  onAccessLost?: () => void;
};

/** The loading card shown while the session or the workspace selection cannot yet be trusted. */
function SegmentLoading() {
  return (
    <View className="p-4">
      <Text accessibilityRole="progressbar" accessibilityLiveRegion="polite">
        {CUSTOMER_SEGMENT_MESSAGES.loading}
      </Text>
    </View>
  );
}

/** The refusal card; it is a plain notice with no cache side effects. */
function SegmentRefusalNotice() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">{CUSTOMER_SEGMENT_MESSAGES.forbidden}</Text>
    </View>
  );
}

/** Signed-out or no-workspace notice; retired readers purge only their own exact partitions. */
function SegmentSignedOut() {
  return (
    <View className="p-4">
      <SegmentInfoNotice message={CUSTOMER_SEGMENT_MESSAGES.signedOut} />
    </View>
  );
}

/** The exact tag and search being read, with a monotonic generation that never repeats, even for A -> B -> A. */
type SegmentFilter = { tagId: string | null; search: string | null; generation: number };
const INITIAL_FILTER: SegmentFilter = { tagId: null, search: null, generation: 0 };

/**
 * Tag picker, selection and member list for one visit; remounting resets all of it and drops its cached reads.
 * A tag change or a new search drops the applied search and the cursor, so the list restarts from the first page.
 */
function SegmentReads({
  scope,
  reader,
  visit,
}: {
  scope: CustomerSegmentScope;
  reader: CustomerSegmentReader;
  visit: SegmentReadVisit;
}) {
  const [filter, setFilter] = useState<SegmentFilter>(INITIAL_FILTER);
  // Updated synchronously on every filter change, so same-tick callbacks and late reads see the newest filter.
  const latestFilter = useRef(filter);
  const { tagId: selectedTagId, search } = filter;
  const filterGuard: CustomerSegmentFilterGuard = {
    generation: filter.generation,
    isLatest: () => latestFilter.current.generation === filter.generation,
  };
  const [visitKey] = useState(() => [CUSTOMER_SEGMENT_QUERY_KEY, visit.id] as const);
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const twoPane = width >= CUSTOMER_SEGMENT_TWO_PANE_MIN_WIDTH;
  const tags = useSegmentTags(scope, reader, visit);
  const members = useSegmentMembers(scope, reader, selectedTagId, search, visit, filterGuard);
  const accessLost =
    visit.refused || isPrivateReadRefusal(tags.error) || isPrivateReadRefusal(members.error);
  const isCurrent = useCurrentRenderCheck(visit, accessLost);

  // Nothing read for this visit outlives it, even when a retired query settles after the view is gone.
  useLayoutEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey: visitKey });
      queryClient.removeQueries({ queryKey: visitKey });
    },
    [queryClient, visitKey]
  );

  // An opening-local refusal closes its partition too, even before an outer route unmounts.
  useLayoutEffect(() => {
    if (accessLost) {
      void queryClient.cancelQueries({ queryKey: visitKey });
      queryClient.removeQueries({ queryKey: visitKey });
    }
  }, [accessLost, queryClient, visitKey]);

  /** Moves to a new exact tag and search with the next generation; an unchanged filter keeps its generation. */
  const commitFilter = (tagId: string | null, nextSearch: string | null) => {
    const previous = latestFilter.current;
    if (previous.tagId === tagId && previous.search === nextSearch) return;
    const next = { tagId, search: nextSearch, generation: previous.generation + 1 };
    latestFilter.current = next;
    setFilter(next);
  };

  /** True only for the exact filter generation this render shows, so a callback retained across a change does nothing. */
  const isCurrentFilter = () => isCurrent() && filterGuard.isLatest();

  /** Selects an existing tag and drops any search applied to the previous tag; re-selecting the same tag does nothing. */
  const selectTag = (tagId: string) => {
    if (!isCurrentFilter()) return;
    const live = queryClient.getQueryState<
      InfiniteData<Awaited<ReturnType<CustomerSegmentReader['listTags']>>>
    >(tags.queryKey);
    // The observer flags can lag between an event and render. Consult the actual cache fetch metadata.
    const fetchMore =
      live?.fetchMeta && 'fetchMore' in live.fetchMeta ? live.fetchMeta.fetchMore : null;
    const forward =
      typeof fetchMore === 'object' &&
      fetchMore !== null &&
      'direction' in fetchMore &&
      fetchMore.direction === 'forward';
    const settled = live?.fetchStatus === 'idle' && live.status === 'success';
    const laterPage =
      forward &&
      (live?.fetchStatus === 'fetching' ||
        (live?.fetchStatus === 'idle' && live.status === 'error')) &&
      !isPrivateReadRefusal(live?.error);
    if (
      (!settled && !laterPage) ||
      !live?.data?.pages.some((page) => page.items.some((item) => item.tagId === tagId))
    )
      return;
    commitFilter(tagId, null);
  };

  /** Returns to the tag picker on a narrow screen and drops the applied search with the selection. */
  const backToTags = () => {
    if (!isCurrentFilter()) return;
    commitFilter(null, null);
  };

  /** Applies a search (or null for the full member list), but only for the tag the submitting form belongs to. */
  const applySearch = (nextSearch: string | null, formTagId: string) => {
    if (!isCurrentFilter() || latestFilter.current.tagId !== formTagId) return;
    commitFilter(formTagId, nextSearch);
  };

  // Any server refusal, even a late one on a later page, a retired tag or search, replaces everything loaded.
  if (accessLost) return <SegmentRefusalNotice />;

  // A background refetch or failed head read cannot keep showing old private data. A failed later page may
  // retain its already verified pages under the same still-current authorization; retry is explicit.
  const tagData =
    tags.isRefetching || (tags.isError && !tags.isFetchNextPageError) ? undefined : tags.data;
  const memberData =
    members.isRefetching || (members.isError && !members.isFetchNextPageError)
      ? undefined
      : members.data;
  const tagOptions = mergeSegmentTagPages(tagData?.pages ?? []);
  const memberItems = mergeSegmentMemberPages(memberData?.pages ?? []);
  const selectedOption = tagOptions.find((option) => option.tagId === selectedTagId);
  // The name and the exact count come from the server's response for the selected tag, never from the loaded rows.
  const tagName =
    members.isRefetching || (members.isError && !members.isFetchNextPageError)
      ? ''
      : (memberData?.pages[0]?.tag.name ?? selectedOption?.name ?? '');
  const matchingCount = memberData?.pages[0]?.matchingCount;
  const tagFailure = tags.isError ? classifySegmentFailure(tags.error) : null;
  const memberFailure = members.isError ? classifySegmentFailure(members.error) : null;
  const showTags = twoPane || selectedTagId === null;
  const showMembers = selectedTagId !== null;
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      <Text accessibilityRole="header" variant="title" className="mb-3">
        Customer segments
      </Text>
      <View className={`min-h-0 flex-1 gap-4 ${twoPane ? 'flex-row' : ''}`}>
        {showTags ? (
          <View className={`min-h-0 flex-1 ${twoPane ? 'max-w-md' : ''}`}>
            <SegmentTagList
              pending={tags.isPending || tags.isRefetching}
              failure={tagFailure}
              items={tagOptions}
              hasMore={tags.hasNextPage}
              limited={Boolean(tagData && tags.limited)}
              loadingMore={tags.isFetchingNextPage}
              selectedTagId={selectedTagId}
              onRetry={() => {
                if (isCurrentFilter()) tags.retryCurrent();
              }}
              onLoadMore={() => {
                if (isCurrentFilter()) tags.loadCurrent();
              }}
              onSelect={selectTag}
            />
          </View>
        ) : null}
        {showMembers ? (
          <View className="min-h-0 flex-1 gap-3">
            {twoPane ? null : (
              <Button
                label={CUSTOMER_SEGMENT_MESSAGES.backToTags}
                variant="secondary"
                onPress={backToTags}
              />
            )}
            <View className="gap-1">
              {tagName ? (
                <Text accessibilityRole="header" variant="title">
                  {tagName}
                </Text>
              ) : null}
              {matchingCount !== undefined ? (
                <Text
                  accessibilityLabel={`Matching customers: ${matchingCount}`}
                  className="text-muted-foreground"
                >
                  {formatSegmentCount(matchingCount)}
                </Text>
              ) : null}
            </View>
            {selectedTagId ? (
              <SegmentSearchForm
                key={selectedTagId}
                tagId={selectedTagId}
                onSubmit={applySearch}
                onClear={(formTagId) => applySearch(null, formTagId)}
              />
            ) : null}
            <SegmentMemberList
              searched={search !== null}
              pending={members.isPending || members.isRefetching}
              failure={memberFailure}
              items={memberItems}
              hasMore={members.hasNextPage}
              limited={Boolean(memberData && members.limited)}
              loadingMore={members.isFetchingNextPage}
              onRetry={() => {
                if (isCurrentFilter()) members.retryCurrent();
              }}
              onLoadMore={() => {
                if (isCurrentFilter()) members.loadCurrent();
              }}
            />
          </View>
        ) : twoPane ? (
          <SegmentInfoNotice message={CUSTOMER_SEGMENT_MESSAGES.chooseTag} />
        ) : null}
      </View>
    </View>
  );
}

/** One registered read lifetime for this exact authorized host opening. */
function ActiveSegmentReads({
  scope,
  reader,
  latch,
  access,
}: {
  scope: CustomerSegmentScope;
  reader: CustomerSegmentReader;
  latch: SegmentLatch;
  access: NonNullable<Props['access']>;
}) {
  const identity = useMemo(() => ({ reader, latch }), [reader, latch]);
  const visit = useSegmentReadVisit(
    latch,
    () => access.isCurrent() && onlineManager.isOnline(),
    identity,
    access.onOpeningLost
  );
  return <SegmentReads scope={scope} reader={reader} visit={visit} />;
}

/** A refusal belongs to the real actor/transport, not to an individual mounted screen or temporary readiness stretch. */
function ScopedCustomerSegments({
  scope,
  ready,
  reader,
  access,
  onAccessLost,
}: Props & { scope: CustomerSegmentScope }) {
  const queryClient = useQueryClient();
  const latch =
    access?.latch ?? segmentLatchFor(queryClient, reader, reader, segmentIdentity(scope));
  const refused = useSegmentRefusal(latch, onAccessLost);
  const online = useSyncExternalStore(
    onlineManager.subscribe.bind(onlineManager),
    () => onlineManager.isOnline(),
    () => false
  );
  if (!ready) return <SegmentLoading />;
  if (refused) return <SegmentRefusalNotice />;
  if (!access || !access.isCurrent() || !online) return <SegmentLoading />;
  return (
    <ActiveSegmentReads
      key={access.epoch}
      scope={scope}
      reader={reader}
      latch={latch}
      access={access}
    />
  );
}

/** Fails closed: no coherent actor, explicit current proof or permission means no private reads or content. */
export function CustomerSegmentsScreen({ scope, ready, reader, access, onAccessLost }: Props) {
  if (!scope) return ready ? <SegmentSignedOut /> : <SegmentLoading />;
  if (!canReadCustomerSegments(scope.permissions))
    return ready ? <SegmentRefusalNotice /> : <SegmentLoading />;
  return (
    <ScopedCustomerSegments
      key={JSON.stringify(customerSegmentScopeKey(scope))}
      scope={scope}
      ready={ready}
      reader={reader}
      access={access}
      onAccessLost={onAccessLost}
    />
  );
}
