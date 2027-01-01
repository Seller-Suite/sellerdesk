import { Button, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { View } from 'react-native';

import { STOCK_HISTORY_DATE_NOTE } from './constants';
import type { StockHistoryDateDraft, StockHistoryWindow } from './types';
import { parseStockHistoryDates } from './utils';

/** Edits a UTC date window locally and applies it, or clears it, only on an explicit press. */
export function StockHistoryDateFilter({
  onApply,
}: {
  onApply: (window: StockHistoryWindow) => void;
}) {
  const [draft, setDraft] = useState<StockHistoryDateDraft>({ fromDate: '', toDate: '' });
  const [message, setMessage] = useState<string>();
  const apply = () => {
    const parsed = parseStockHistoryDates(draft);
    if (!parsed.valid) {
      setMessage(parsed.message);
      return;
    }
    setMessage(undefined);
    onApply(parsed.window);
  };
  return (
    <View className="gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel="From date (UTC)"
          placeholder="From YYYY-MM-DD"
          value={draft.fromDate}
          maxLength={10}
          onChangeText={(fromDate) => setDraft((current) => ({ ...current, fromDate }))}
          onSubmitEditing={apply}
          invalid={message !== undefined}
          className="lg:flex-1"
        />
        <TextInput
          accessibilityLabel="To date (UTC)"
          placeholder="To YYYY-MM-DD"
          value={draft.toDate}
          maxLength={10}
          onChangeText={(toDate) => setDraft((current) => ({ ...current, toDate }))}
          onSubmitEditing={apply}
          invalid={message !== undefined}
          className="lg:flex-1"
        />
        <Button label="Apply dates" onPress={apply} />
        <Button
          label="Clear dates"
          variant="secondary"
          onPress={() => {
            setDraft({ fromDate: '', toDate: '' });
            setMessage(undefined);
            onApply({});
          }}
        />
      </View>
      <Text className="text-muted-foreground">{STOCK_HISTORY_DATE_NOTE}</Text>
      {message ? (
        <Text accessibilityRole="alert" className="text-destructive">
          {message}
        </Text>
      ) : null}
    </View>
  );
}
