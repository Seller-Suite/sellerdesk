import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { isPrivateReadRefusal, usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import {
  CUSTOMER_SEGMENT_MESSAGES,
  CUSTOMER_SEGMENT_QUERY_KEY,
  CUSTOMER_SEGMENT_TWO_PANE_MIN_WIDTH,
} from './constants';
import { useCurrentRenderCheck, useSegmentMembers, useSegmentTags } from './hooks';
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
  /** Called once per visit when the server refuses a read, so the caller can refresh the current authorization. */
  onAccessLost?: () => void;
};

/** The loading card shown while the session or the workspace selection cannot yet be trusted. */
function SegmentLoading() {
  return (
    <View className="p-4">
      <Text>{CUSTOMER_SEGMENT_MESSAGES.loading}</Text>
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

/** Removes every cached segment read, so a later remount cannot flash data read under authorization now lost. */
function usePurgeSegmentReads() {
  const queryClient = useQueryClient();
  useEffect(() => {
    queryClient.removeQueries({ queryKey: [CUSTOMER_SEGMENT_QUERY_KEY] });
  }, [queryClient]);
}

/** The refusal shown in place of the whole view once no read is mounted; it also purges cached reads. */
function SegmentAccessRefused() {
  usePurgeSegmentReads();
  return <SegmentRefusalNotice />;
}

/** Signed-out or no-workspace notice; it purges cached segment reads for the same reason a refusal does. */
function SegmentSignedOut() {
  usePurgeSegmentReads();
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
  visit: PrivateReadVisit;
}) {
  const [filter, setFilter] = useState<SegmentFilter>(INITIAL_FILTER);
  // Updated synchronously on every filter change, so same-tick callbacks and late reads see the newest filter.
  const latestFilter = useRef(filter);
  const { tagId: selectedTagId, search } = filter;
  const filterGuard: CustomerSegmentFilterGuard = {
    generation: filter.generation,
    isLatest: () => latestFilter.current.generation === filter.generation,
  };
  const [visitKey] = useState(() => customerSegmentScopeKey(scope));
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

  const tagOptions = mergeSegmentTagPages(tags.data?.pages ?? []);
  const memberItems = mergeSegmentMemberPages(members.data?.pages ?? []);
  const selectedOption = tagOptions.find((option) => option.tagId === selectedTagId);
  // The name and the exact count come from the server's response for the selected tag, never from the loaded rows.
  const tagName = members.data?.pages[0]?.tag.name ?? selectedOption?.name ?? '';
  const matchingCount = members.data?.pages[0]?.matchingCount;
  const tagFailure = tags.isError ? classifySegmentFailure(tags.error) : null;
  const memberFailure = members.isError ? classifySegmentFailure(members.error) : null;
  const showTags = twoPane || selectedTagId === null;
  const showMembers = selectedTagId !== null;
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      <Text accessibilityRole="header" variant="title" className="mb-3">
        Customer segments
      </Text>
      <View className="min-h-0 flex-1 gap-4 lg:flex-row">
        {showTags ? (
          <View className="min-h-0 flex-1 lg:max-w-md">
            <SegmentTagList
              pending={tags.isPending}
              failure={tagFailure}
              items={tagOptions}
              hasMore={tags.hasNextPage}
              loadingMore={tags.isFetchingNextPage}
              selectedTagId={selectedTagId}
              onRetry={() => {
                if (isCurrent()) void tags.refetch();
              }}
              onLoadMore={() => {
                if (isCurrent() && !tags.isFetching) void tags.fetchNextPage();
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
              pending={members.isPending}
              failure={memberFailure}
              items={memberItems}
              hasMore={members.hasNextPage}
              loadingMore={members.isFetchingNextPage}
              onRetry={() => {
                if (isCurrentFilter()) void members.refetch();
              }}
              onLoadMore={() => {
                if (isCurrentFilter() && !members.isFetching) void members.fetchNextPage();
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

/**
 * Owns the refusal latch for one authenticated visit. A refusal sticks until the visit identity changes (a different
 * user, session, client, workspace or permission set remounts this component); while the session or workspace
 * selection is not ready the reads are unmounted but the latch is kept.
 */
function ScopedCustomerSegments({
  scope,
  ready,
  reader,
  onAccessLost,
}: Props & { scope: CustomerSegmentScope }) {
  const visit = usePrivateReadVisit(onAccessLost);
  if (!ready) return <SegmentLoading />;
  if (visit.refused) return <SegmentAccessRefused />;
  return <SegmentReads scope={scope} reader={reader} visit={visit} />;
}

/** Fails closed: not ready, no session or workspace, or no permission renders a notice and reads nothing. */
export function CustomerSegmentsScreen({ scope, ready, reader, onAccessLost }: Props) {
  if (!scope) return ready ? <SegmentSignedOut /> : <SegmentLoading />;
  if (!canReadCustomerSegments(scope.permissions))
    return ready ? <SegmentAccessRefused /> : <SegmentLoading />;
  return (
    <ScopedCustomerSegments
      key={JSON.stringify(customerSegmentScopeKey(scope))}
      scope={scope}
      ready={ready}
      reader={reader}
      onAccessLost={onAccessLost}
    />
  );
}
