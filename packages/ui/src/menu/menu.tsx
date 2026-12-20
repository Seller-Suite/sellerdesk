import { useEffect, useRef } from 'react';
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

// Use an inline dropdown for anchored web actions and a bottom sheet elsewhere.
// On web, Space runs the focused action and arrows, Home and End move focus between actions; Enter is already handled by react-native-web.
export function Menu({ isOpen, onClose, items, title, closeLabel, anchorRef }: MenuProps) {
  const rowNodesRef = useRef<(View | null)[]>([]);

  const dropdown = Platform.OS === 'web' && !!anchorRef;
  const menuRef = useRef<View>(null);

  // Keep outside clicks and Tab navigation free to move focus to their destination.
  useEffect(() => {
    if (!dropdown || !isOpen || typeof document === 'undefined') return;
    const anchor = anchorRef.current;
    const menu = menuRef.current;

    // Ignore events inside the menu or its toggle.
    function dismissOutside({ target }: Event) {
      if (!(target instanceof Node)) return;
      if (menu instanceof Node && menu.contains(target)) return;
      if (anchor instanceof Node && anchor.contains(target)) return;
      onClose();
    }

    // Return keyboard focus to the switcher on cancellation.
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      onClose();
      anchor?.focus();
    }

    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [anchorRef, dropdown, isOpen, onClose]);

  // Start keyboard navigation at the first action when the dropdown opens.
  useEffect(() => {
    if (dropdown && isOpen) rowNodesRef.current[0]?.focus();
  }, [dropdown, isOpen]);

  // Runs a row's action unless it is disabled; the menu closes first so an action that opens another overlay does not stack on top of it.
  function selectItem(item: MenuItem) {
    if (item.disabled) return;
    onClose();
    if (dropdown) anchorRef.current?.focus();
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

  if (dropdown && !isOpen) return null;
  const actions = (
    <Box
      ref={menuRef}
      accessibilityRole="menu"
      accessibilityLabel={dropdown ? title : undefined}
      className={
        dropdown
          ? 'shell-dropdown absolute top-full left-0 mt-1 w-full gap-1 rounded-md border border-border bg-card p-1 shadow-lg'
          : MENU_LIST_CLASSES
      }
      testID="menu-items"
    >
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
  );
  if (dropdown) return actions;

  return (
    <BottomSheet closeLabel={closeLabel} isOpen={isOpen} onClose={onClose} title={title}>
      {actions}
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
      <Text
        numberOfLines={1}
        className={item.destructive ? MENU_DESTRUCTIVE_TEXT_CLASSES : undefined}
        variant="body"
      >
        {item.label}
      </Text>
    </Pressable>
  );
}
