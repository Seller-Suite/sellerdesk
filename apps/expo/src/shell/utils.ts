import type { WorkspaceListItem } from '@repo/contracts';
import type { FloatingBottomNavItem, MenuItem } from '@repo/ui';

import {
  SELECTED_WORKSPACE_STORAGE_PREFIX,
  SHELL_MORE_KEY,
  SWITCHER_CREATE_BUSINESS_KEY,
} from './constants';
import { shellStrings } from './strings';
import type {
  BuiltShellModule,
  SelectionHostBinding,
  SelectionState,
  SerializedSelectionStorage,
  ShellModule,
  WorkspaceSelectionStorage,
} from './types';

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

// Accepts a stored or chosen business id only when it is a non-empty string, so a corrupt value is treated as nothing saved.
export function normalizeWorkspaceId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// Names the session only when it is coherent with the user: both records exist and the session belongs to that user.
export function resolveCoherentSessionId(
  data:
    | { user?: { id?: string } | null; session?: { id?: string; userId?: string } | null }
    | null
    | undefined
): string | undefined {
  const userId = data?.user?.id;
  const session = data?.session;
  if (!userId || !session?.id || session.userId !== userId) return undefined;
  return session.id;
}

// Tells whether the auth client has an answered session: not loading, refreshing or failed. A session in doubt retires the
// workspace list, the selection's readiness and its dispatch, without changing which sign-in the selection belongs to.
export function isSessionSettled(session: {
  isPending?: boolean;
  isRefetching?: boolean;
  error?: unknown;
}): boolean {
  return !session.isPending && !session.isRefetching && !session.error;
}

// Tells whether a selection state still belongs to this user, session and client, so any of the three changing retires it.
export function isSelectionForSignIn(
  selection: SelectionState,
  userId: string | undefined,
  host: SelectionHostBinding | null
): boolean {
  return (
    selection.userId === userId &&
    selection.sessionId === host?.sessionId &&
    selection.client === host?.client
  );
}

// Serialised views already created, so every caller of one storage shares one queue per key.
const serializedStorages = new WeakMap<WorkspaceSelectionStorage, SerializedSelectionStorage>();

// Wraps a selection storage so the writes of one key run strictly in call order, and the last write always lands last.
// A read waits only for the writes made before it, never for another read, so one slow read cannot block the next.
// A guarded write checks its guard again when its turn comes, so a write queued by a sign-in that has since ended never reaches storage.
// The key and the stored value (the raw business id) are passed through unchanged.
export function serializeSelectionStorage(
  storage: WorkspaceSelectionStorage
): SerializedSelectionStorage {
  const existing = serializedStorages.get(storage);
  if (existing) return existing;

  const writeTails = new Map<string, Promise<void>>();
  // Resolves once every write queued so far on the key has settled, whether it succeeded or failed.
  function settledWrites(storageKey: string): Promise<void> {
    return writeTails.get(storageKey) ?? Promise.resolve();
  }
  // Queues one write after the earlier writes of its key; resolves true when it reached storage and false when the guard skipped it.
  function queueWrite(
    storageKey: string,
    workspaceId: string,
    isCurrent: () => boolean
  ): Promise<boolean> {
    const run = settledWrites(storageKey).then(async () => {
      if (!isCurrent()) return false;
      await storage.write(storageKey, workspaceId);
      return true;
    });
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    writeTails.set(storageKey, tail);
    void tail.then(() => {
      if (writeTails.get(storageKey) === tail) writeTails.delete(storageKey);
    });
    return run;
  }

  const serialized: SerializedSelectionStorage = {
    read: (storageKey) => settledWrites(storageKey).then(async () => storage.read(storageKey)),
    write: async (storageKey, workspaceId) => {
      await queueWrite(storageKey, workspaceId, () => true);
    },
    writeIfCurrent: queueWrite,
  };
  serializedStorages.set(storage, serialized);
  return serialized;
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
  '/account-settings': 'settings',
  '/members': 'settings',
  '/business-settings': 'settings',
  '/channels': 'settings',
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
