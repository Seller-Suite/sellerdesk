import type { WorkspaceListItem } from '@repo/contracts';
import type { FloatingBottomNavItem } from '@repo/ui';

import { SELECTED_WORKSPACE_STORAGE_PREFIX, SHELL_MORE_KEY } from './constants';
import { shellStrings } from './strings';
import type { BuiltShellModule, ShellModule, ShellSection } from './types';

// Encodes one key segment so that distinct user ids always produce distinct, SecureStore-safe keys (underscore is escaped too).
export function encodeStorageSegment(value: string): string {
  return Array.from(value, (character) =>
    /^[A-Za-z0-9]$/.test(character)
      ? character
      : `_${(character.codePointAt(0) ?? 0).toString(16)}_`
  ).join('');
}

// Builds the key under which one user's selected business is saved, so users on the same device never share it.
export function buildSelectedWorkspaceStorageKey(userId: string): string {
  return `${SELECTED_WORKSPACE_STORAGE_PREFIX}.${encodeStorageSegment(userId)}`;
}

// Chooses the business to show: the preferred one while it is still listed, otherwise the first listed one.
export function resolveSelectedWorkspace(
  workspaces: readonly WorkspaceListItem[],
  preferredId: string | null
): WorkspaceListItem | undefined {
  const preferred = workspaces.find(({ id }) => id === preferredId);
  return preferred ?? workspaces[0];
}

// Type guard for modules whose screen exists, so their href can be used for navigation.
export function isBuiltModule(module: ShellModule): module is BuiltShellModule {
  return module.isBuilt;
}

// The built modules in declared order; planned modules never reach navigation.
export function getBuiltModules(modules: readonly ShellModule[]): BuiltShellModule[] {
  return modules.filter(isBuiltModule);
}

// Sidebar groups for the workspace and growth lists, each with its built modules; a group without built modules is left out.
export function groupSidebarModules(
  modules: readonly ShellModule[]
): { section: Extract<ShellSection, 'workspace' | 'growth'>; modules: BuiltShellModule[] }[] {
  const built = getBuiltModules(modules);
  return (['workspace', 'growth'] as const)
    .map((section) => ({ section, modules: built.filter((module) => module.section === section) }))
    .filter((group) => group.modules.length > 0);
}

// Built modules shown in the sidebar footer, above the account control.
export function getFooterModules(modules: readonly ShellModule[]): BuiltShellModule[] {
  return getBuiltModules(modules).filter((module) => module.section === 'footer');
}

// Built modules that sit on the mobile bar as their own tabs.
export function getPrimaryTabModules(modules: readonly ShellModule[]): BuiltShellModule[] {
  return getBuiltModules(modules).filter((module) => module.mobileTab === 'primary');
}

// Built modules listed in the More menu; an empty list means the More tab is not shown.
export function getMoreMenuModules(modules: readonly ShellModule[]): BuiltShellModule[] {
  return getBuiltModules(modules).filter((module) => module.mobileTab === 'more');
}

// Items for the mobile bar: the primary tabs, then the More menu button only when the More menu has built modules.
export function buildMobileNavItems(
  primaryModules: readonly BuiltShellModule[],
  moreModules: readonly BuiltShellModule[],
  isMoreOpen = false
): FloatingBottomNavItem[] {
  const primaryItems = primaryModules.map((module) => ({
    key: module.key,
    label: module.shortLabel ?? module.label,
    icon: module.icon,
  }));
  if (moreModules.length === 0) return primaryItems;
  return [
    ...primaryItems,
    {
      key: SHELL_MORE_KEY,
      label: shellStrings.moreLabel,
      icon: 'ellipsis',
      opensMenu: true,
      isMenuOpen: isMoreOpen,
    },
  ];
}

// Key of the built module whose route is the current path, or undefined on a screen that belongs to no module.
export function resolveActiveModuleKey(
  modules: readonly ShellModule[],
  pathname: string
): string | undefined {
  return getBuiltModules(modules).find((module) => module.href === pathname)?.key;
}

// Key that the mobile bar should highlight: the primary tab itself, or More when the open screen is in the More menu.
export function resolveMobileActiveKey(
  primaryModules: readonly BuiltShellModule[],
  moreModules: readonly BuiltShellModule[],
  activeModuleKey: string | undefined
): string {
  if (primaryModules.some((module) => module.key === activeModuleKey)) return activeModuleKey ?? '';
  if (moreModules.some((module) => module.key === activeModuleKey)) return SHELL_MORE_KEY;
  return '';
}
