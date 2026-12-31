import { Button, Chip } from '@repo/ui';
import { View } from 'react-native';

import { INBOX_FILTER_STRINGS } from './constants';
import { InboxFilterSheet } from './inboxFilterSheet';
import type { useInboxFilters } from './useInboxFilters';

/**
 * The Filters button, the chips for what is applied, and the sheet. The sheet callbacks are bound to the
 * opening they were rendered for, so a handler kept after the sheet closed cannot change the filter.
 */
export function InboxFilterControl({ filters }: { filters: ReturnType<typeof useInboxFilters> }) {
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
          onPress={open}
        />
        {fromLabel ? <Chip label={fromLabel} /> : null}
        {toLabel ? <Chip label={toLabel} /> : null}
      </View>
      <InboxFilterSheet
        key={sheetSession ?? 'closed'}
        visible={sheetSession !== null}
        value={applied}
        onApply={(value) => sheetSession !== null && apply(sheetSession, value)}
        onReset={() => sheetSession !== null && reset(sheetSession)}
        onClose={() => sheetSession !== null && close(sheetSession)}
      />
    </View>
  );
}
