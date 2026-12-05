import { Icon, Pressable, Text, TextInput } from '@repo/ui';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Platform,
  ScrollView,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
  type ViewProps,
} from 'react-native';

import { SELECT_LIST_MAX_HEIGHT_CLASS } from '../../constants';
import type { SelectOption } from '../../types';
import {
  filterOptions,
  getDefaultActiveIndex,
  hasExactOption,
  moveActiveIndex,
  scrollNodeIntoView,
} from '../../utils';

export type SelectPanelProps = {
  options: readonly SelectOption[];
  value: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  searchPlaceholder: string;
  noMatchesLabel: string;
  /** Longest text the search box accepts; set when a typed value is stored as written. */
  searchMaxLength?: number;
  /** Offers the typed text as its own choice when it matches no option; the label receives the typed text. */
  customOptionLabel?: (typedText: string) => string;
};

// The open part of a select: a search box and a scrolling list of matches. It is mounted only while open,
// so the search text resets each time, and it scrolls itself into view on web when it opens below the fold.
export function SelectPanel({
  customOptionLabel,
  noMatchesLabel,
  onClose,
  onSelect,
  options,
  searchMaxLength,
  searchPlaceholder,
  value,
}: SelectPanelProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [keyboardIndex, setKeyboardIndex] = useState<number>();
  const panelRef = useRef<View>(null);
  const rowRefs = useRef<(View | null)[]>([]);
  const matches = filterOptions(options, query);
  const typedText = query.trim();
  const canAddCustom =
    customOptionLabel !== undefined && typedText !== '' && !hasExactOption(options, typedText);
  const customRowCount = canAddCustom ? 1 : 0;
  const rowCount = customRowCount + matches.length;
  const activeIndex = Math.min(
    keyboardIndex ?? getDefaultActiveIndex(matches, typedText, canAddCustom),
    Math.max(rowCount - 1, 0)
  );
  // The highlight shows once the seller navigates or types, so Enter's target is always visible and a fresh list is not pre-marked.
  const isActiveVisible = rowCount > 0 && (keyboardIndex !== undefined || typedText !== '');
  const webSearchProps = Platform.OS === 'web' && {
    'aria-activedescendant': isActiveVisible ? `${listId}-${activeIndex}` : undefined,
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-expanded': true,
    blurOnSubmit: false,
    role: 'combobox' as const,
  };

  useEffect(() => {
    scrollNodeIntoView(panelRef.current);
  }, []);

  useEffect(() => {
    if (keyboardIndex !== undefined) scrollNodeIntoView(rowRefs.current[keyboardIndex]);
  }, [keyboardIndex]);

  // Updates the search text and drops any arrow-key position, since the rows have changed.
  function changeQuery(nextQuery: string) {
    setQuery(nextQuery);
    setKeyboardIndex(undefined);
  }

  // Chooses the highlighted row's value: the typed custom text first when offered, otherwise the matching option.
  function submitSearch() {
    if (!isActiveVisible) return;
    const picked =
      canAddCustom && activeIndex === 0 ? typedText : matches[activeIndex - customRowCount]?.value;
    if (picked !== undefined) onSelect(picked);
  }

  // Handles search-box keys: Escape closes the list, and the arrow keys move the highlighted row.
  function handleSearchKey(event: NativeSyntheticEvent<TextInputKeyPressEventData>) {
    const { key } = event.nativeEvent;
    if (key === 'Escape') {
      onClose();
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
    event.preventDefault();
    setKeyboardIndex(
      isActiveVisible
        ? moveActiveIndex(activeIndex, key === 'ArrowDown' ? 1 : -1, rowCount)
        : activeIndex
    );
  }

  return (
    <View className="gap-2 rounded-sm border border-input bg-card p-2" ref={panelRef}>
      <TextInput
        {...webSearchProps}
        accessibilityLabel={searchPlaceholder}
        aria-required={false}
        submitBehavior="submit"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        maxLength={searchMaxLength}
        onChangeText={changeQuery}
        onKeyPress={handleSearchKey}
        onSubmitEditing={submitSearch}
        placeholder={searchPlaceholder}
        returnKeyType="done"
        value={query}
        variant="form"
      />
      <ScrollView
        className={SELECT_LIST_MAX_HEIGHT_CLASS}
        keyboardShouldPersistTaps="handled"
        nativeID={listId}
        nestedScrollEnabled
        // React Native Web supports the DOM listbox role, which is absent from RN's Role type.
        role={Platform.OS === 'web' ? ('listbox' as ViewProps['role']) : undefined}
        testID={listId}
      >
        {canAddCustom ? (
          <Pressable
            accessibilityRole="none"
            role="option"
            className={`min-h-11 flex-row items-center rounded-sm px-4 py-2 hover:bg-muted ${isActiveVisible && activeIndex === 0 ? 'bg-muted' : ''}`}
            nativeID={`${listId}-0`}
            onPress={() => onSelect(typedText)}
            ref={(node) => {
              rowRefs.current[0] = node;
            }}
          >
            <Text className="flex-1 text-primary" variant="label">
              {customOptionLabel(typedText)}
            </Text>
          </Pressable>
        ) : null}
        {matches.map((option, matchIndex) => {
          const isSelected = option.value === value;
          const rowIndex = customRowCount + matchIndex;
          const isActive = isActiveVisible && rowIndex === activeIndex;
          return (
            <Pressable
              accessibilityLabel={option.label}
              accessibilityRole="none"
              role="option"
              accessibilityState={{ selected: isSelected }}
              className={`min-h-11 flex-row items-center gap-2 rounded-sm px-4 py-2 hover:bg-muted ${isActive ? 'bg-muted' : isSelected ? 'bg-accent' : ''}`}
              key={option.value}
              nativeID={`${listId}-${rowIndex}`}
              onPress={() => onSelect(option.value)}
              ref={(node) => {
                rowRefs.current[rowIndex] = node;
              }}
            >
              {option.leading ? <Text variant="bodyCompact">{option.leading}</Text> : null}
              <Text className="flex-1" variant="bodyCompact">
                {option.label}
              </Text>
              {isSelected ? <Icon color="primary" icon="check" size={16} /> : null}
            </Pressable>
          );
        })}
        {matches.length === 0 && !canAddCustom ? (
          <Text className="px-4 py-2 text-muted-foreground" variant="bodyCompact">
            {noMatchesLabel}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}
