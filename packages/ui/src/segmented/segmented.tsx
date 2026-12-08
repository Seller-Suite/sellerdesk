import { useRef } from 'react';
import { Platform, type View } from 'react-native';

import { Box } from '../box';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  SEGMENTED_BADGE_CLASSES,
  SEGMENTED_LABEL_CLASSES,
  SEGMENTED_SELECTED_TAB_CLASSES,
  SEGMENTED_TAB_CLASSES,
  SEGMENTED_TRACK_CLASSES,
} from './constants';
import type { SegmentedItem, SegmentedKeyDownEvent, SegmentedTabKeyboardProps } from './types';
import {
  buildTabAccessibleLabel,
  formatTabCount,
  resolveNextTabIndex,
  resolveTabIndex,
} from './utils';

export type SegmentedProps = {
  accessibilityLabel: string;
  items: readonly SegmentedItem[];
  onChange: (key: string) => void;
  value: string;
};

// Renders a tablist of filter tabs. On web, arrows, Home and End move focus and select the tab (automatic activation), with a roving tabindex.
// Counts show as a badge (hidden at 0, 99+ above 99) and the exact count is part of the tab's accessible name.
export function Segmented({ accessibilityLabel, items, onChange, value }: SegmentedProps) {
  const tabNodesRef = useRef<(View | null)[]>([]);

  // Calls onChange only for a tab that is not already selected, so repeated presses do not repeat the change.
  function selectTab(key: string) {
    if (key !== value) onChange(key);
  }

  // Focuses the tab at the given index on web, then selects it.
  function focusAndSelectTab(index: number) {
    const item = items[index];
    if (!item) return;

    if (Platform.OS === 'web') tabNodesRef.current[index]?.focus();
    selectTab(item.key);
  }

  // Builds the keydown handler for one tab; arrows, Home and End move to the target tab and other keys are ignored.
  function createTabKeyDownHandler(index: number) {
    // Moves to the target tab for a navigation key and suppresses the browser's default scroll for it.
    return function handleTabKeyDown(event: SegmentedKeyDownEvent) {
      const nextIndex = resolveNextTabIndex(event.nativeEvent.key, index, items.length);
      if (nextIndex === null) return;

      event.preventDefault?.();
      focusAndSelectTab(nextIndex);
    };
  }

  return (
    <Box
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="tablist"
      className={SEGMENTED_TRACK_CLASSES}
    >
      {items.map((item, index) => {
        const isSelected = item.key === value;
        const keyboardProps: SegmentedTabKeyboardProps = {
          onKeyDown: createTabKeyDownHandler(index),
          tabIndex: resolveTabIndex(Platform.OS, isSelected),
        };
        // A zero count is announced through the accessible name but drawn as no badge.
        const badgeCount = item.count !== undefined && item.count > 0 ? item.count : undefined;

        return (
          <Pressable
            accessibilityLabel={buildTabAccessibleLabel(item.label, item.count)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isSelected }}
            className={joinClassNames(
              SEGMENTED_TAB_CLASSES,
              isSelected && SEGMENTED_SELECTED_TAB_CLASSES
            )}
            key={item.key}
            onPress={() => selectTab(item.key)}
            ref={(node: View | null) => {
              tabNodesRef.current[index] = node;
            }}
            {...keyboardProps}
          >
            <Text
              className={
                isSelected ? SEGMENTED_LABEL_CLASSES.selected : SEGMENTED_LABEL_CLASSES.unselected
              }
              numberOfLines={1}
              variant="label"
            >
              {item.label}
            </Text>
            {badgeCount !== undefined ? (
              <Box className={SEGMENTED_BADGE_CLASSES}>
                <Text className="text-primary-foreground" variant="caption">
                  {formatTabCount(badgeCount)}
                </Text>
              </Box>
            ) : null}
          </Pressable>
        );
      })}
    </Box>
  );
}
