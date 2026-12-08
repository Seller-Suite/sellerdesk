import { FloatingBottomNav, Menu, type MenuItem } from '@repo/ui';
import type { Href } from 'expo-router';
import { useState } from 'react';

import { SHELL_MODULES, SHELL_MORE_KEY } from './constants';
import { shellStrings } from './strings';
import {
  buildMobileNavItems,
  getMoreMenuModules,
  getPrimaryTabModules,
  resolveMobileActiveKey,
} from './utils';

export type ShellBottomNavProps = {
  activeModuleKey: string | undefined;
  bottomInset: number;
  onNavigate: (href: Href) => void;
};

// Mobile navigation: a floating bar of the built primary modules, plus More when the More menu has built modules.
export function ShellBottomNav({ activeModuleKey, bottomInset, onNavigate }: ShellBottomNavProps) {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const primaryModules = getPrimaryTabModules(SHELL_MODULES);
  const moreModules = getMoreMenuModules(SHELL_MODULES);
  const items = buildMobileNavItems(primaryModules, moreModules, isMoreOpen);

  if (items.length === 0) return null;

  const moreItems: MenuItem[] = moreModules.map((module) => ({
    key: module.key,
    label: module.label,
    icon: module.icon,
    onPress: () => onNavigate(module.href),
  }));

  // Opens the More menu, or navigates to the primary module whose tab was pressed.
  function selectTab(key: string) {
    if (key === SHELL_MORE_KEY) {
      setIsMoreOpen(true);
      return;
    }
    const module = primaryModules.find((candidate) => candidate.key === key);
    if (module) onNavigate(module.href);
  }

  return (
    <>
      <FloatingBottomNav
        activeKey={resolveMobileActiveKey(primaryModules, moreModules, activeModuleKey)}
        bottomInset={bottomInset}
        items={items}
        onSelect={selectTab}
      />
      {moreItems.length > 0 ? (
        <Menu
          isOpen={isMoreOpen}
          items={moreItems}
          onClose={() => setIsMoreOpen(false)}
          title={shellStrings.moreTitle}
        />
      ) : null}
    </>
  );
}
