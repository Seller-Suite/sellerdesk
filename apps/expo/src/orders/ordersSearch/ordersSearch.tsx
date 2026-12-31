import { Button, Text, TextInput } from '@repo/ui';
import { useWindowDimensions, View } from 'react-native';

import {
  ORDERS_SEARCH_DESKTOP_MIN_WIDTH,
  ORDERS_SEARCH_LABELS,
  ORDERS_SEARCH_MAX_LENGTH,
} from './constants';
import type { OrdersSearchProps } from './types';

/** Order search for the landing: Enter on the keyboard and the Find button run the same single explicit search. */
export function OrdersSearch({
  draft,
  invalid,
  canSearchCustomer,
  onDraftChange,
  onSubmit,
  onClear,
}: OrdersSearchProps) {
  const { width } = useWindowDimensions();
  const size = width >= ORDERS_SEARCH_DESKTOP_MIN_WIDTH ? 'desktop' : 'narrow';
  const { placeholder, visibleFind, visibleClear } = ORDERS_SEARCH_LABELS;

  /** An invalid draft sends nothing, from the keyboard or the button. */
  function submit() {
    if (!invalid) onSubmit();
  }

  return (
    <>
      <View className="mb-3 gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel={ORDERS_SEARCH_LABELS.input}
          placeholder={
            size === 'narrow'
              ? placeholder.narrow
              : canSearchCustomer
                ? placeholder.desktopWithCustomer
                : placeholder.desktop
          }
          returnKeyType="search"
          enterKeyHint="search"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={submit}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          maxLength={ORDERS_SEARCH_MAX_LENGTH}
          value={draft}
          onChangeText={onDraftChange}
          invalid={invalid}
          className="lg:flex-1"
        />
        <Button
          label={visibleFind[size]}
          accessibilityLabel={ORDERS_SEARCH_LABELS.find}
          disabled={invalid}
          onPress={submit}
        />
        <Button
          label={visibleClear[size]}
          accessibilityLabel={ORDERS_SEARCH_LABELS.clear}
          variant="secondary"
          onPress={onClear}
        />
      </View>
      {invalid ? (
        <Text accessibilityRole="alert" className="mb-2 text-destructive">
          {ORDERS_SEARCH_LABELS.invalid}
        </Text>
      ) : null}
    </>
  );
}
