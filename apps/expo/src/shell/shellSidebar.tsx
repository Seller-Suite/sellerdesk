import { desktopDensity } from '@repo/theme';
import { Box, Icon, IconButton, Pressable, Text } from '@repo/ui';
import { Link } from 'expo-router';
import { useState } from 'react';
import { Platform, ScrollView } from 'react-native';

import {
  SHELL_MODULES,
  SIDEBAR_COLLAPSED_CLASSES,
  SIDEBAR_EXPANDED_CLASSES,
  SIDEBAR_ROW_CLASSES,
  SIDEBAR_ROW_SELECTED_CLASSES,
} from './constants';
import { useComingSoon } from './hooks/useComingSoon';
import { shellStrings } from './strings';
import type { ShellModule } from './types';
import { buildModuleComingSoonMessage } from './utils';
import { WorkspaceSwitcher } from './workspaceSwitcher';

export type ShellSidebarProps = {
  activeModuleKey: string | undefined;
};

// Desktop sidebar: the business switcher on top, every module in one scrolling list as in Figma, and the collapse toggle at the bottom.
// Only the module list scrolls, so every module stays reachable on short viewports.
export function ShellSidebar({ activeModuleKey }: ShellSidebarProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const toggleLabel = isCollapsed ? shellStrings.expandSidebar : shellStrings.collapseSidebar;

  return (
    <Box
      className={`shell-sidebar web:z-10 h-full shrink-0 gap-4 border-r border-border bg-transparent py-3 ${
        isCollapsed
          ? `shell-sidebar-compact ${SIDEBAR_COLLAPSED_CLASSES}`
          : SIDEBAR_EXPANDED_CLASSES
      }`}
    >
      <Box className={isCollapsed && Platform.OS !== 'web' ? 'items-center px-2' : 'web:z-10 px-3'}>
        <WorkspaceSwitcher isCompact={isCollapsed} isCard />
      </Box>
      <ScrollView className="min-h-0 flex-1" contentContainerClassName="gap-2 web:gap-1 px-3">
        {SHELL_MODULES.map((module) => (
          <ShellNavRow
            isActive={module.key === activeModuleKey}
            isCollapsed={isCollapsed}
            key={module.key}
            module={module}
          />
        ))}
      </ScrollView>
      <Box
        className={
          Platform.OS === 'web' ? 'items-start px-2' : isCollapsed ? 'items-center px-2' : 'px-3'
        }
      >
        <IconButton
          accessibilityLabel={toggleLabel}
          accessibilityState={{ expanded: !isCollapsed }}
          onPress={() => setIsCollapsed((previous) => !previous)}
          size="sm"
        >
          <Icon
            color="mutedForeground"
            icon={isCollapsed ? 'panelLeftOpen' : 'panelLeftClose'}
            size={20}
          />
        </IconButton>
      </Box>
    </Box>
  );
}

export type ShellNavRowProps = {
  module: ShellModule;
  isActive: boolean;
  isCollapsed: boolean;
};

// One sidebar entry. A built module is an Expo Router Link with asChild, so web renders a real anchor and Enter follows it;
// a planned module is a button that says it is coming soon. Collapsed, a row keeps its accessible name and shows only the icon.
function ShellNavRow({ module, isActive, isCollapsed }: ShellNavRowProps) {
  const showComingSoon = useComingSoon();
  const rowClasses = `${SIDEBAR_ROW_CLASSES} ${isActive ? SIDEBAR_ROW_SELECTED_CLASSES : ''} ${
    Platform.OS === 'web'
      ? 'shell-sidebar-row overflow-hidden'
      : isCollapsed
        ? 'justify-center px-0'
        : ''
  }`;
  const content = (
    <>
      <Icon
        color={isActive ? 'primary' : 'mutedForeground'}
        icon={module.icon}
        size={Platform.OS === 'web' ? desktopDensity.icon.default : 24}
      />
      {isCollapsed && Platform.OS !== 'web' ? null : (
        <Text
          aria-hidden={isCollapsed}
          className={`shell-sidebar-label ${isActive ? 'text-primary' : 'text-foreground'}`}
          numberOfLines={1}
          variant="body"
        >
          {module.label}
        </Text>
      )}
    </>
  );

  if (!module.isBuilt) {
    return (
      <Pressable
        accessibilityLabel={module.label}
        className={rowClasses}
        onPress={() => showComingSoon(buildModuleComingSoonMessage(module.label))}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <Link asChild href={module.href} replace>
      <Pressable
        accessibilityLabel={module.label}
        accessibilityRole="link"
        accessibilityState={{ selected: isActive }}
        className={rowClasses}
      >
        {content}
      </Pressable>
    </Link>
  );
}
