import { Box, Icon, IconButton, Pressable, Text } from '@repo/ui';
import { Link } from 'expo-router';
import { useState } from 'react';

import { AccountControl } from './accountControl';
import {
  SHELL_MODULES,
  SIDEBAR_COLLAPSED_CLASSES,
  SIDEBAR_EXPANDED_CLASSES,
  SIDEBAR_ROW_CLASSES,
  SIDEBAR_ROW_SELECTED_CLASSES,
  SIDEBAR_SECTION_HEADINGS,
} from './constants';
import { shellStrings } from './strings';
import type { BuiltShellModule } from './types';
import { getFooterModules, groupSidebarModules } from './utils';
import { WorkspaceSwitcher } from './workspaceSwitcher';

export type ShellSidebarProps = {
  activeModuleKey: string | undefined;
};

// Desktop sidebar: the business switcher and collapse toggle on top, the built module groups, then Settings and the account control at the bottom.
export function ShellSidebar({ activeModuleKey }: ShellSidebarProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const groups = groupSidebarModules(SHELL_MODULES);
  const footerModules = getFooterModules(SHELL_MODULES);
  const toggleLabel = isCollapsed ? shellStrings.expandSidebar : shellStrings.collapseSidebar;

  return (
    <Box
      className={`h-full gap-4 border-r border-border bg-card py-3 ${
        isCollapsed ? SIDEBAR_COLLAPSED_CLASSES : SIDEBAR_EXPANDED_CLASSES
      }`}
    >
      <Box className={isCollapsed ? 'items-center gap-2 px-2' : 'flex-row items-center gap-2 px-3'}>
        <Box className={isCollapsed ? undefined : 'min-w-0 flex-1'}>
          <WorkspaceSwitcher isCompact={isCollapsed} />
        </Box>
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
      <Box className="flex-1 gap-4 px-2">
        {groups.map((group) => (
          <Box className="gap-1" key={group.section}>
            {isCollapsed ? null : (
              <Text className="px-3 text-muted-foreground" variant="caption">
                {SIDEBAR_SECTION_HEADINGS[group.section]}
              </Text>
            )}
            {group.modules.map((module) => (
              <ShellNavRow
                isActive={module.key === activeModuleKey}
                isCollapsed={isCollapsed}
                key={module.key}
                module={module}
              />
            ))}
          </Box>
        ))}
      </Box>
      <Box className="gap-1 border-t border-border px-2 pt-3">
        {footerModules.map((module) => (
          <ShellNavRow
            isActive={module.key === activeModuleKey}
            isCollapsed={isCollapsed}
            key={module.key}
            module={module}
          />
        ))}
        <AccountControl isCompact={isCollapsed} />
      </Box>
    </Box>
  );
}

export type ShellNavRowProps = {
  module: BuiltShellModule;
  isActive: boolean;
  isCollapsed: boolean;
};

// One sidebar link to a built module: an Expo Router Link with asChild, so web renders a real anchor with the route and Enter follows it.
// It replaces the open screen like the bottom bar does; collapsed, it keeps its accessible name and shows only the icon.
function ShellNavRow({ module, isActive, isCollapsed }: ShellNavRowProps) {
  return (
    <Link asChild href={module.href} replace>
      <Pressable
        accessibilityLabel={module.label}
        accessibilityRole="link"
        accessibilityState={{ selected: isActive }}
        className={`${SIDEBAR_ROW_CLASSES} ${isActive ? SIDEBAR_ROW_SELECTED_CLASSES : ''} ${
          isCollapsed ? 'justify-center px-0' : ''
        }`}
      >
        <Icon color={isActive ? 'primary' : 'mutedForeground'} icon={module.icon} size={20} />
        {isCollapsed ? null : (
          <Text
            className={isActive ? 'text-primary' : 'text-foreground'}
            numberOfLines={1}
            variant="label"
          >
            {module.label}
          </Text>
        )}
      </Pressable>
    </Link>
  );
}
