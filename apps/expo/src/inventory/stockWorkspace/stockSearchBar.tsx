import { Button, Text, TextInput } from '@repo/ui';
import { View } from 'react-native';

import { STOCK_SEARCH_MAX_LENGTH } from './constants';
import { normalizeStockSearch } from './utils';

/** Applies a literal variant or SKU search only on submit, so edits do not fire requests. */
export function StockSearchBar({
  draft,
  onDraftChange,
  onSearch,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSearch: (value: string) => void;
}) {
  const { value, valid } = normalizeStockSearch(draft);
  return (
    <View className="mb-3 gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel="Search variants or SKU"
          placeholder="Search variants or SKU"
          value={draft}
          maxLength={STOCK_SEARCH_MAX_LENGTH}
          onChangeText={onDraftChange}
          onSubmitEditing={() => {
            if (valid) onSearch(value);
          }}
          returnKeyType="search"
          invalid={!valid}
          className="lg:flex-1"
        />
        <Button label="Search" disabled={!valid} onPress={() => onSearch(value)} />
        <Button
          label="Clear search"
          variant="secondary"
          onPress={() => {
            onDraftChange('');
            onSearch('');
          }}
        />
      </View>
      {valid ? null : (
        <Text accessibilityRole="alert" className="text-destructive">
          Remove unsupported characters.
        </Text>
      )}
    </View>
  );
}
