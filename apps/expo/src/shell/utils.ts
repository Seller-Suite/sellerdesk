import type { WorkspaceListItem } from '@repo/contracts';
import type { FloatingBottomNavItem, MenuItem } from '@repo/ui';

import {
  SELECTED_WORKSPACE_STORAGE_PREFIX,
  SHELL_MORE_KEY,
  SWITCHER_CREATE_BUSINESS_KEY,
} from './constants';
import { shellStrings } from './strings';
import type { BuiltShellModule, ShellModule } from './types';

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

// The built modules in declared order; only these have a route to navigate to.
export function getBuiltModules(modules: readonly ShellModule[]): BuiltShellModule[] {
  return modules.filter(isBuiltModule);
}

// Modules that sit on the mobile bar as their own tabs, built or planned, in declared order.
export function getPrimaryTabModules(modules: readonly ShellModule[]): ShellModule[] {
  return modules.filter((module) => module.mobileTab === 'primary');
}

// Modules listed in the More menu, built or planned, in declared order.
export function getMoreMenuModules(modules: readonly ShellModule[]): ShellModule[] {
  return modules.filter((module) => module.mobileTab === 'more');
}

// Message shown when someone selects a planned module whose screen does not exist yet.
export function buildModuleComingSoonMessage(label: string): string {
  return shellStrings.moduleComingSoon(label);
}

// Menu rows for switching business: one row per business, with a check on the selected one, then Create business.
export function buildBusinessMenuItems({
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onCreateBusiness,
}: {
  workspaces: readonly WorkspaceListItem[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateBusiness: () => void;
}): MenuItem[] {
  return [
    ...workspaces.map((workspace): MenuItem => ({
      key: workspace.id,
      label: workspace.name,
      icon: workspace.id === selectedWorkspaceId ? 'check' : undefined,
      onPress: () => onSelectWorkspace(workspace.id),
    })),
    {
      key: SWITCHER_CREATE_BUSINESS_KEY,
      label: shellStrings.createBusiness,
      icon: 'plus',
      onPress: onCreateBusiness,
    },
  ];
}

// Items for the mobile bar: the primary tabs, then the More menu button when the More menu has modules.
export function buildMobileNavItems(
  primaryModules: readonly ShellModule[],
  moreModules: readonly ShellModule[],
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

// Workspace screens that sit outside their module's own route but belong to it, by path and owning module key.
// Keys, not routes, so the module's route can change without this list following.
const SCREEN_MODULE_KEYS: Readonly<Record<string, string>> = {
  '/members': 'settings',
  '/business-settings': 'settings',
};

// The path without a trailing slash, so "/orders/" is the same screen as "/orders"; the root path stays "/".
function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

// Key of the built module that owns the current path, or undefined on a screen that belongs to no module.
// A path belongs to a module when it is the module's route, a screen below it ("/orders/o-1") or a listed screen of that module.
// Matching is by whole path segment, so "/ordersx" does not belong to "/orders".
export function resolveActiveModuleKey(
  modules: readonly ShellModule[],
  pathname: string
): string | undefined {
  const path = trimTrailingSlash(pathname);
  const builtModules = getBuiltModules(modules);
  const ownerKey = SCREEN_MODULE_KEYS[path];
  const listedModule = ownerKey
    ? builtModules.find((module) => module.key === ownerKey)
    : undefined;
  if (listedModule) return listedModule.key;
  const matches = builtModules.filter(
    (module) =>
      typeof module.href === 'string' &&
      (path === trimTrailingSlash(module.href) ||
        path.startsWith(`${trimTrailingSlash(module.href)}/`))
  );
  // The longest matching route wins, so a module nested under another still gets its own screens.
  return matches.sort((a, b) => String(b.href).length - String(a.href).length)[0]?.key;
}

// Key that the mobile bar should highlight: the primary tab itself, or More when the open screen is in the More menu.
export function resolveMobileActiveKey(
  primaryModules: readonly ShellModule[],
  moreModules: readonly ShellModule[],
  activeModuleKey: string | undefined
): string {
  if (primaryModules.some((module) => module.key === activeModuleKey)) return activeModuleKey ?? '';
  if (moreModules.some((module) => module.key === activeModuleKey)) return SHELL_MORE_KEY;
  return '';
}
