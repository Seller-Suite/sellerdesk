import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  NAV_BADGE_CLASSES,
  NAV_BOTTOM_SPACING_CLASSES,
  NAV_CONTAINER_CLASSES,
  NAV_TAB_CLASSES,
  NAV_TAB_SELECTED_CLASSES,
  NAV_WRAPPER_CLASSES,
} from './constants';
import type { FloatingBottomNavProps, FloatingBottomNavTabProps } from './types';
import { formatBadgeCount, shouldShowBadge } from './utils';

export type { FloatingBottomNavItem, FloatingBottomNavProps } from './types';

// Mobile bottom navigation as a floating rounded pill; it renders only the tabs it is given and reports the chosen key.
export function FloatingBottomNav({
  items,
  activeKey,
  onSelect,
  bottomInset = 0,
  accessibilityLabel = 'Main navigation',
}: FloatingBottomNavProps) {
  return (
    // The bottom inset is a runtime safe-area value, which class names cannot express, so it is the one inline style here.
    <Box
      className={NAV_WRAPPER_CLASSES}
      style={{ paddingBottom: bottomInset }}
      testID="floating-bottom-nav-inset"
    >
      <Box
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="tablist"
        className={joinClassNames(NAV_CONTAINER_CLASSES, NAV_BOTTOM_SPACING_CLASSES)}
      >
        {items.map((item) => (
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

// One tab: a selectable tab role at 44 pt, with the selected surface and a count badge that appears only above zero.
function FloatingBottomNavTab({ item, isActive, onSelect }: FloatingBottomNavTabProps) {
  const hasBadge = shouldShowBadge(item.badgeCount);
  const badgeText = formatBadgeCount(item.badgeCount ?? 0);

  return (
    <Pressable
      accessibilityLabel={hasBadge ? `${item.label}, ${badgeText}` : item.label}
      accessibilityRole="tab"
      accessibilityState={{ selected: isActive }}
      className={joinClassNames(NAV_TAB_CLASSES, isActive && NAV_TAB_SELECTED_CLASSES)}
      onPress={() => onSelect(item.key)}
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
