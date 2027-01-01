import { Button, Chip } from '@repo/ui';
import { View } from 'react-native';

import { channelChipLabel, type InboxChannelRosterView } from '../channelRoster';

import { INBOX_FILTER_STRINGS } from './constants';
import { InboxFilterSheet } from './inboxFilterSheet';
import type { useInboxFilters } from './useInboxFilters';

/**
 * The Filters button, the chips for what is applied, and the sheet. The sheet callbacks are bound to the
 * opening they were rendered for, so a handler kept after the sheet closed cannot change the filter.
 */
export function InboxFilterControl({
  filters,
  roster,
  datesOnly = false,
}: {
  filters: ReturnType<typeof useInboxFilters>;
  roster?: InboxChannelRosterView;
  datesOnly?: boolean;
}) {
  const { applied, sheetSession, activeCount, open, close, apply, reset } = filters;
  const fromLabel = applied.from ? INBOX_FILTER_STRINGS.chipFrom(applied.from) : undefined;
  const toLabel = applied.to ? INBOX_FILTER_STRINGS.chipTo(applied.to) : undefined;
  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          label={
            activeCount ? INBOX_FILTER_STRINGS.openActive(activeCount) : INBOX_FILTER_STRINGS.open
          }
          onPress={() => {
            roster?.refresh();
            open();
          }}
        />
        {applied.channelId ? (
          <Chip label={channelChipLabel(roster?.channels ?? [], applied.channelId)} />
        ) : null}
        {fromLabel ? <Chip label={fromLabel} /> : null}
        {toLabel ? <Chip label={toLabel} /> : null}
      </View>
      <InboxFilterSheet
        key={sheetSession ?? 'closed'}
        visible={sheetSession !== null}
        value={applied}
        onApply={(value, stillValid) =>
          sheetSession !== null && apply(sheetSession, value, stillValid)
        }
        onReset={() => {
          if (sheetSession === null) return;
          // Without a current roster, reset only dates; the applied channel is carried.
          if (datesOnly) apply(sheetSession, { channelId: applied.channelId });
          else reset(sheetSession);
        }}
        onClose={() => sheetSession !== null && close(sheetSession)}
        roster={roster}
        editor={filters.editor}
        isOpeningCurrent={filters.isCurrent}
      />
    </View>
  );
}
