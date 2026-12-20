import { Box, Icon, Pressable, Select, Text, TextInput } from '@repo/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  Platform,
  type TextInput as NativeTextInput,
  type View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
  type ViewProps,
} from 'react-native';

import { SELECT_LIST_MAX_HEIGHT_CLASS } from '../../constants';
import type { SelectOption } from '../../types';
import { filterOptions, getDefaultActiveIndex, hasExactOption, moveActiveIndex } from '../../utils';

import { SELECT_PANEL_GAP } from './constants';
import { getSelectPanelPlacement, revealSelectRow, subscribeToSelectDismissal } from './utils';

export type SelectPanelProps = {
  options: readonly SelectOption[];
  value: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  onDismiss: () => void;
  searchPlaceholder: string;
  noMatchesLabel: string;
  /** Longest text the search box accepts; set when a typed value is stored as written. */
  searchMaxLength?: number;
  /** Offers the typed text as its own choice when it matches no option; the label receives the typed text. */
  customOptionLabel?: (typedText: string) => string;
};

// Renders the searchable option list as an anchored popup on web and inline on native.
export function SelectPanel({
  customOptionLabel,
  noMatchesLabel,
  onClose,
  onDismiss,
  onSelect,
  options,
  searchMaxLength,
  searchPlaceholder,
  value,
}: SelectPanelProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [keyboardIndex, setKeyboardIndex] = useState<number>();
  const isWeb = Platform.OS === 'web';
  const panelRef = useRef<View>(null);
  const searchRef = useRef<NativeTextInput>(null);
  const listRef = useRef<View>(null);
  const [placement, setPlacement] = useState<ReturnType<typeof getSelectPanelPlacement>>();
  const isPositioned = placement !== undefined;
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
  const webSearchProps = isWeb && {
    'aria-activedescendant': isActiveVisible ? `${listId}-${activeIndex}` : undefined,
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-expanded': true,
    blurOnSubmit: false,
    role: 'combobox' as const,
  };

  useLayoutEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const panel = panelRef.current as unknown as HTMLElement | null;
    const anchor = panel?.parentElement;
    if (!panel || !anchor) return;

    // Lift the panel above ancestor stacking contexts without moving it out of the select's DOM.
    const usesTopLayer = typeof panel.showPopover === 'function';
    if (usesTopLayer) {
      panel.setAttribute('popover', 'manual');
      panel.showPopover();
    }

    // Repositions the popup as the page or viewport moves, leaving internal list scrolling alone.
    function updatePlacement(event?: Event) {
      if (!anchor || !panel || (event?.target instanceof Node && panel.contains(event.target)))
        return;
      const list = listRef.current as unknown as HTMLElement | null;
      // Use the list's natural height up to the design limit, even when the popup is already constrained.
      const maxListHeight = list ? Number.parseFloat(window.getComputedStyle(list).maxHeight) : 0;
      const listHeight = Math.min(
        list?.scrollHeight ?? 0,
        Number.isFinite(maxListHeight) ? maxListHeight : Infinity
      );
      const preferredHeight = panel.scrollHeight - (list?.clientHeight ?? 0) + listHeight;
      const anchorRect = anchor.getBoundingClientRect();
      const measured = getSelectPanelPlacement(anchorRect, window.innerHeight, preferredHeight);
      if (usesTopLayer) {
        panel.style.left = `${anchorRect.left}px`;
        panel.style.width = `${anchorRect.width}px`;
        panel.style.top = measured.opensAbove
          ? 'auto'
          : `${anchorRect.bottom + SELECT_PANEL_GAP}px`;
        panel.style.bottom = measured.opensAbove
          ? `${window.innerHeight - anchorRect.top + SELECT_PANEL_GAP}px`
          : 'auto';
      }
      setPlacement((previous) =>
        previous?.opensAbove === measured.opensAbove && previous.maxHeight === measured.maxHeight
          ? previous
          : measured
      );
    }

    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
      if (usesTopLayer) {
        panel.hidePopover();
        panel.removeAttribute('popover');
      }
    };
  }, [isWeb]);

  useLayoutEffect(() => {
    if (!isWeb || !isPositioned) return;
    (searchRef.current as unknown as HTMLInputElement | null)?.focus({ preventScroll: true });
  }, [isPositioned, isWeb]);

  useEffect(() => {
    if (!isWeb) return;
    const panel = panelRef.current as unknown as HTMLElement | null;
    const anchor = panel?.parentElement;
    if (!anchor) return;
    return subscribeToSelectDismissal(anchor, onDismiss);
  }, [isWeb, onDismiss]);

  useEffect(() => {
    if (!isWeb || !isActiveVisible) return;
    revealSelectRow(
      listRef.current as unknown as HTMLElement | null,
      rowRefs.current[activeIndex] as unknown as HTMLElement | null
    );
  }, [activeIndex, isActiveVisible, isWeb, query]);

  // Returns keyboard focus to the trigger without moving the page.
  function restoreTriggerFocus() {
    if (!isWeb) return;
    const panel = panelRef.current as unknown as HTMLElement | null;
    (panel?.parentElement?.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true });
  }

  // Commits a keyboard or pointer selection and returns focus to the trigger.
  function chooseOption(nextValue: string) {
    restoreTriggerFocus();
    onSelect(nextValue);
  }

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
    if (picked !== undefined) chooseOption(picked);
  }

  // Handles search-box keys: Escape closes the list, and the arrow keys move the highlighted row.
  function handleSearchKey(event: NativeSyntheticEvent<TextInputKeyPressEventData>) {
    const { key } = event.nativeEvent;
    if (key === 'Escape' || key === 'Tab') {
      restoreTriggerFocus();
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

  const listRole = 'listbox' as ViewProps['role'];
  const optionsContent = (
    <>
      {canAddCustom ? (
        <Pressable
          accessibilityRole="none"
          role="option"
          tabIndex={isWeb ? -1 : undefined}
          className={`min-h-11 flex-row items-center rounded-sm px-4 py-2 hover:bg-muted ${isActiveVisible && activeIndex === 0 ? 'bg-muted' : ''}`}
          nativeID={`${listId}-0`}
          onPress={() => chooseOption(typedText)}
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
            tabIndex={isWeb ? -1 : undefined}
            accessibilityState={{ selected: isSelected }}
            className={`min-h-11 flex-row items-center gap-2 rounded-sm px-4 py-2 hover:bg-muted ${isActive ? 'bg-muted' : isSelected ? 'bg-accent' : ''}`}
            key={option.value}
            nativeID={`${listId}-${rowIndex}`}
            onPress={() => chooseOption(option.value)}
            ref={(node) => {
              rowRefs.current[rowIndex] = node;
            }}
          >
            {option.leading ? <Text variant="bodyCompact">{option.leading}</Text> : null}
            <Text numberOfLines={1} className="flex-1" variant="bodyCompact">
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
    </>
  );

  return (
    <Box
      className={`gap-2 rounded-sm border border-input bg-card p-2 ${isWeb ? `workspace-select-panel absolute left-0 z-20 w-full shadow-md ${isPositioned ? '' : 'invisible'} ${placement?.opensAbove ? 'bottom-full mb-2' : 'top-full mt-2'}` : ''}`}
      ref={panelRef}
      style={isWeb && placement ? { maxHeight: placement.maxHeight } : undefined}
    >
      <TextInput
        {...webSearchProps}
        accessibilityLabel={searchPlaceholder}
        aria-required={false}
        submitBehavior="submit"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={!isWeb}
        className={isWeb ? 'shrink-0 outline-none' : undefined}
        maxLength={searchMaxLength}
        onChangeText={changeQuery}
        onKeyPress={handleSearchKey}
        onSubmitEditing={submitSearch}
        placeholder={searchPlaceholder}
        ref={searchRef}
        returnKeyType="done"
        value={query}
        variant="form"
      />
      {isWeb ? (
        <Box
          className={`${SELECT_LIST_MAX_HEIGHT_CLASS} workspace-select-scrollbar min-h-0 shrink overflow-y-auto overscroll-contain`}
          nativeID={listId}
          ref={listRef}
          role={listRole}
          testID={listId}
        >
          {optionsContent}
        </Box>
      ) : (
        <Select.ScrollView
          className={SELECT_LIST_MAX_HEIGHT_CLASS}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          {optionsContent}
        </Select.ScrollView>
      )}
    </Box>
  );
}
