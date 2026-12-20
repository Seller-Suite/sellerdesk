import { FloatingBottomNav, Menu, type MenuItem } from '@repo/ui';
import type { Href } from 'expo-router';
import { useState } from 'react';

import { SHELL_MODULES, SHELL_MORE_KEY } from './constants';
import { useComingSoon } from './hooks/useComingSoon';
import { shellStrings } from './strings';
import type { ShellModule } from './types';
import {
  buildMobileNavItems,
  buildModuleComingSoonMessage,
  getMoreMenuModules,
  getPrimaryTabModules,
  resolveMobileActiveKey,
} from './utils';

export type ShellBottomNavProps = {
  activeModuleKey: string | undefined;
  bottomInset: number;
  onNavigate: (href: Href) => void;
};

// Mobile navigation: a floating bar of the primary modules and a More menu with the rest, as in Figma.
// A planned module on the bar or in the menu says it is coming soon instead of navigating.
export function ShellBottomNav({ activeModuleKey, bottomInset, onNavigate }: ShellBottomNavProps) {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const showComingSoon = useComingSoon();
  const primaryModules = getPrimaryTabModules(SHELL_MODULES);
  const moreModules = getMoreMenuModules(SHELL_MODULES);
  const items = buildMobileNavItems(primaryModules, moreModules, isMoreOpen);

  if (items.length === 0) return null;

  // Opens a built module's screen, or says that a planned module is coming soon.
  function openModule(module: ShellModule) {
    if (module.isBuilt) onNavigate(module.href);
    else showComingSoon(buildModuleComingSoonMessage(module.label));
  }

  const moreItems: MenuItem[] = moreModules.map((module) => ({
    key: module.key,
    label: module.label,
    icon: module.icon,
    onPress: () => openModule(module),
  }));

  // Opens the More menu, or opens the primary module whose tab was pressed.
  function selectTab(key: string) {
    if (key === SHELL_MORE_KEY) {
      setIsMoreOpen(true);
      return;
    }
    const module = primaryModules.find((candidate) => candidate.key === key);
    if (module) openModule(module);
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
