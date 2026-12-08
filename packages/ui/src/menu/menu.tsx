import { BottomSheet } from '../bottomSheet';
import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';

import { MENU_DESTRUCTIVE_TEXT_CLASSES, MENU_ITEM_CLASSES, MENU_LIST_CLASSES } from './constants';
import type { MenuProps, MenuRowProps } from './types';

export type { MenuItem, MenuProps } from './types';

// Action list shown in a bottom sheet on every platform; choosing an action closes the menu, then runs it.
export function Menu({ isOpen, onClose, items, title, closeLabel }: MenuProps) {
  return (
    <BottomSheet closeLabel={closeLabel} isOpen={isOpen} onClose={onClose} title={title}>
      <Box accessibilityRole="menu" className={MENU_LIST_CLASSES} testID="menu-items">
        {items.map((item) => (
          <MenuRow
            item={item}
            key={item.key}
            onSelect={() => {
              // Closing first means an action that opens another overlay does not stack on top of the menu.
              onClose();
              item.onPress();
            }}
          />
        ))}
      </Box>
    </BottomSheet>
  );
}

// One action row: a menuitem with an optional icon, the destructive tone when set, and no press when disabled.
function MenuRow({ item, onSelect }: MenuRowProps) {
  return (
    <Pressable
      accessibilityLabel={item.label}
      accessibilityRole="menuitem"
      className={MENU_ITEM_CLASSES}
      disabled={item.disabled}
      onPress={onSelect}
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
