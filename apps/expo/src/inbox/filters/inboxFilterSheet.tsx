import { BottomSheet, Button, FormField, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { INBOX_DATE_FIELD_MAX_LENGTH, INBOX_FILTER_STRINGS } from './constants';
import type { InboxFilterDraft, InboxFilterErrors, InboxFilterValue } from './types';
import { draftFromInboxFilter, validateInboxFilterDraft } from './utils';

export type InboxFilterSheetProps = {
  visible: boolean;
  value: InboxFilterValue;
  onApply: (value: InboxFilterValue) => void;
  onReset: () => void;
  onClose: () => void;
};

/**
 * Edits the supported secondary filters: a from date and a before date. Typed dates are checked inline and
 * applied only when valid; the channel filter is absent by design until a real channel roster read exists.
 */
export function InboxFilterSheet({
  visible,
  value,
  onApply,
  onReset,
  onClose,
}: InboxFilterSheetProps) {
  const { bottom: bottomInset } = useSafeAreaInsets();
  const [draft, setDraft] = useState<InboxFilterDraft>(() => draftFromInboxFilter(value));
  const [errors, setErrors] = useState<InboxFilterErrors>({});
  // Validates the typed dates and hands a valid filter to the owner; invalid text stays on screen with its message.
  const applyDraft = () => {
    const result = validateInboxFilterDraft(draft, value);
    if (result.ok) {
      setErrors({});
      onApply(result.value);
    } else {
      setErrors(result.errors);
    }
  };
  // Edits one field and clears only that field's stale message.
  const editField = (field: keyof InboxFilterDraft, text: string) => {
    setDraft((current) => ({ ...current, [field]: text }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };
  return (
    <BottomSheet
      isOpen={visible}
      onClose={onClose}
      title={INBOX_FILTER_STRINGS.sheetTitle}
      closeLabel={INBOX_FILTER_STRINGS.closeLabel}
      bottomInset={bottomInset}
    >
      <View className="gap-4">
        <Text className="text-muted-foreground">{INBOX_FILTER_STRINGS.intro}</Text>
        <FormField
          label={INBOX_FILTER_STRINGS.fromLabel}
          error={errors.from}
          hint={INBOX_FILTER_STRINGS.dateHint}
        >
          <TextInput
            value={draft.from}
            onChangeText={(text) => editField('from', text)}
            placeholder={INBOX_FILTER_STRINGS.datePlaceholder}
            maxLength={INBOX_DATE_FIELD_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            onSubmitEditing={applyDraft}
          />
        </FormField>
        <FormField
          label={INBOX_FILTER_STRINGS.toLabel}
          error={errors.to}
          hint={INBOX_FILTER_STRINGS.dateHint}
        >
          <TextInput
            value={draft.to}
            onChangeText={(text) => editField('to', text)}
            placeholder={INBOX_FILTER_STRINGS.datePlaceholder}
            maxLength={INBOX_DATE_FIELD_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            onSubmitEditing={applyDraft}
          />
        </FormField>
        <View className="flex-row flex-wrap gap-3">
          <Button variant="secondary" label={INBOX_FILTER_STRINGS.reset} onPress={onReset} />
          <Button label={INBOX_FILTER_STRINGS.apply} onPress={applyDraft} />
        </View>
      </View>
    </BottomSheet>
  );
}
