import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  NAV_BADGE_CLASSES,
  NAV_BOTTOM_SPACING_CLASSES,
  NAV_CONTAINER_CLASSES,
  NAV_MENU_TAB_CLASSES,
  NAV_TAB_CLASSES,
  NAV_TAB_SELECTED_CLASSES,
  NAV_TABLIST_CLASSES,
  NAV_WRAPPER_CLASSES,
} from './constants';
import type {
  FloatingBottomNavPopupProps,
  FloatingBottomNavProps,
  FloatingBottomNavTabProps,
} from './types';
import { formatBadgeCount, shouldShowBadge } from './utils';

export type { FloatingBottomNavItem, FloatingBottomNavProps } from './types';

// Mobile bottom navigation as a floating rounded pill; route items are tabs in a tablist, and menu items (More) are buttons after it.
export function FloatingBottomNav({
  items,
  activeKey,
  onSelect,
  bottomInset = 0,
  accessibilityLabel = 'Main navigation',
}: FloatingBottomNavProps) {
  const tabItems = items.filter((item) => !item.opensMenu);
  const menuItems = items.filter((item) => item.opensMenu);

  return (
    // The bottom inset is a runtime safe-area value, which class names cannot express, so it is the one inline style here.
    <Box
      className={NAV_WRAPPER_CLASSES}
      style={{ paddingBottom: bottomInset }}
      testID="floating-bottom-nav-inset"
    >
      <Box className={joinClassNames(NAV_CONTAINER_CLASSES, NAV_BOTTOM_SPACING_CLASSES)}>
        {/* The tablist holds only the route tabs, so a menu button is never a child of a tab list. */}
        <Box
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="tablist"
          className={NAV_TABLIST_CLASSES}
        >
          {tabItems.map((item) => (
            <FloatingBottomNavTab
              isActive={item.key === activeKey}
              item={item}
              key={item.key}
              onSelect={onSelect}
            />
          ))}
        </Box>
        {menuItems.map((item) => (
          <FloatingBottomNavTab
            isActive={item.key === activeKey}
            item={item}
            key={item.key}
            onSelect={onSelect}
          />
        ))}
      </Box>
    </Box>
  );
}

// One nav item: a tab with the selected surface and a count badge above zero, or a menu button with its expanded state.
function FloatingBottomNavTab({ item, isActive, onSelect }: FloatingBottomNavTabProps) {
  const hasBadge = shouldShowBadge(item.badgeCount);
  const badgeText = formatBadgeCount(item.badgeCount ?? 0);
  const isMenu = item.opensMenu === true;
  const accessibilityRole = isMenu ? 'button' : 'tab';
  const accessibilityState = isMenu
    ? { expanded: item.isMenuOpen === true }
    : { selected: isActive };
  // The popup attribute only exists for menu buttons; React Native's typings omit it, so it is typed here.
  const popupProps: FloatingBottomNavPopupProps = isMenu ? { 'aria-haspopup': 'menu' } : {};

  return (
    <Pressable
      accessibilityLabel={hasBadge ? `${item.label}, ${badgeText}` : item.label}
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      className={joinClassNames(
        isMenu ? NAV_MENU_TAB_CLASSES : NAV_TAB_CLASSES,
        isActive && NAV_TAB_SELECTED_CLASSES
      )}
      onPress={() => onSelect(item.key)}
      {...popupProps}
    >
      <Icon color={isActive ? 'primary' : 'mutedForeground'} icon={item.icon} size={20} />
      <Text className={isActive ? 'text-primary' : 'text-muted-foreground'} variant="caption">
        {item.label}
      </Text>
      {hasBadge ? (
        <Box className={NAV_BADGE_CLASSES}>
          <Text className="text-primary-foreground" variant="caption">
            {badgeText}
          </Text>
        </Box>
      ) : null}
    </Pressable>
  );
}
