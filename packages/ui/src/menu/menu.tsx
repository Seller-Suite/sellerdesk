import { useRef } from 'react';
import { Platform, type View } from 'react-native';

import { BottomSheet } from '../bottomSheet';
import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';

import { MENU_DESTRUCTIVE_TEXT_CLASSES, MENU_ITEM_CLASSES, MENU_LIST_CLASSES } from './constants';
import type { MenuItem, MenuKeyDownEvent, MenuProps, MenuRowProps } from './types';
import { isMenuSpaceKey, resolveMenuFocusIndex } from './utils';

export type { MenuItem, MenuProps } from './types';

// Action list shown in a bottom sheet on every platform; choosing an action closes the menu, then runs it.
// On web, Space runs the focused action and arrows, Home and End move focus between actions; Enter is already handled by react-native-web.
export function Menu({ isOpen, onClose, items, title, closeLabel }: MenuProps) {
  const rowNodesRef = useRef<(View | null)[]>([]);

  // Runs a row's action unless it is disabled; the menu closes first so an action that opens another overlay does not stack on top of it.
  function selectItem(item: MenuItem) {
    if (item.disabled) return;
    onClose();
    item.onPress();
  }

  // Moves focus to the action at the given index on web, where DOM focus exists.
  function focusRow(index: number) {
    if (Platform.OS === 'web') rowNodesRef.current[index]?.focus();
  }

  // Builds the keydown handler for one action: Space runs it, and arrow, Home and End keys move focus to another action.
  function createRowKeyDownHandler(index: number, item: MenuItem) {
    // Handles one key press on this action's row: Space runs it, and navigation keys move focus.
    return function handleRowKeyDown(event: MenuKeyDownEvent) {
      const { key } = event.nativeEvent;

      if (isMenuSpaceKey(key)) {
        event.preventDefault?.();
        selectItem(item);
        return;
      }

      const targetIndex = resolveMenuFocusIndex(key, index, items.length);
      if (targetIndex === null) return;

      event.preventDefault?.();
      focusRow(targetIndex);
    };
  }

  return (
    <BottomSheet closeLabel={closeLabel} isOpen={isOpen} onClose={onClose} title={title}>
      <Box accessibilityRole="menu" className={MENU_LIST_CLASSES} testID="menu-items">
        {items.map((item, index) => (
          <MenuRow
            item={item}
            key={item.key}
            onKeyDown={createRowKeyDownHandler(index, item)}
            onSelect={() => selectItem(item)}
            registerNode={(node) => {
              rowNodesRef.current[index] = node;
            }}
          />
        ))}
      </Box>
    </BottomSheet>
  );
}

// One action row: a menuitem with an optional icon, the destructive tone when set, and no press when disabled; it also takes the web keyboard handler and focus registration.
function MenuRow({ item, onKeyDown, onSelect, registerNode }: MenuRowProps) {
  // Keyboard props that the React Native Pressable typings omit but react-native-web forwards to the DOM.
  const keyboardProps: Pick<MenuRowProps, 'onKeyDown'> = { onKeyDown };

  return (
    <Pressable
      accessibilityLabel={item.label}
      accessibilityRole="menuitem"
      className={MENU_ITEM_CLASSES}
      disabled={item.disabled}
      onPress={onSelect}
      ref={registerNode}
      {...keyboardProps}
    >
      {item.icon ? (
        <Icon color={item.destructive ? 'destructive' : 'foreground'} icon={item.icon} size={20} />
      ) : null}
      <Text className={item.destructive ? MENU_DESTRUCTIVE_TEXT_CLASSES : undefined} variant="body">
        {item.label}
      </Text>
    </Pressable>
  );
}
