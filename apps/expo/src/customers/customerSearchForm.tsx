import { Button, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { View } from 'react-native';

import { CUSTOMER_MESSAGES, CUSTOMER_SEARCH_INPUT_MAX_UNITS } from './constants';
import { normalizeCustomerSearch } from './utils';

type Props = {
  /** The typed text, owned by the caller so it survives the list pane unmounting behind a profile. */
  draft: string;
  onDraftChange: (draft: string) => void;
  onSubmit: (search: string) => void;
  onClear: () => void;
};

/** Collects a search term and applies it only on an explicit submit, never while typing. */
export function CustomerSearchForm({ draft, onDraftChange, onSubmit, onClear }: Props) {
  const [invalid, setInvalid] = useState(false);

  /** Validates the draft and submits it, or flags it without sending anything. */
  const submitDraft = () => {
    const search = normalizeCustomerSearch(draft);
    setInvalid(search === null);
    if (search !== null) onSubmit(search);
  };

  /** Clears the draft and the applied search so no earlier results remain on screen. */
  const clearSearch = () => {
    onDraftChange('');
    setInvalid(false);
    onClear();
  };

  return (
    <View className="mb-3 gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel="Search customers"
          placeholder="Search customers by name or phone"
          value={draft}
          maxLength={CUSTOMER_SEARCH_INPUT_MAX_UNITS}
          autoCorrect={false}
          returnKeyType="search"
          invalid={invalid}
          onChangeText={onDraftChange}
          onSubmitEditing={submitDraft}
          className="lg:flex-1"
        />
        <Button label="Search" onPress={submitDraft} />
        <Button label="Clear search" variant="secondary" onPress={clearSearch} />
      </View>
      {invalid ? (
        <Text accessibilityRole="alert" className="text-destructive">
          {CUSTOMER_MESSAGES.searchInvalid}
        </Text>
      ) : null}
    </View>
  );
}
