import {
  SELECTED_WORKSPACE_STORAGE_PREFIX,
  SHELL_MODULES,
  SHELL_MORE_KEY,
} from '../../src/shell/constants';
import type { BuiltShellModule, ShellModule } from '../../src/shell/types';
import {
  buildMobileNavItems,
  buildSelectedWorkspaceStorageKey,
  encodeStorageSegment,
  getMoreMenuModules,
  getPrimaryTabModules,
  groupSidebarModules,
  resolveActiveModuleKey,
  resolveMobileActiveKey,
  resolveSelectedWorkspace,
} from '../../src/shell/utils';
import { ACME_WORKSPACE, GLOBEX_WORKSPACE } from '../utils/shellTestProviders';

// A built module with the given placement, for tests that need modules the shipped navigation does not have yet.
// Every test module points at a typed route, so Href checks stay meaningful; tests that need a specific route pass it.
function builtModule(
  key: string,
  overrides: Partial<Omit<BuiltShellModule, 'isBuilt' | 'key'>> = {}
): BuiltShellModule {
  return {
    key,
    label: key,
    icon: 'house',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: true,
    href: '/home',
    ...overrides,
  };
}

// A planned module, which must never reach any navigation.
function plannedModule(
  key: string,
  overrides: Partial<Omit<ShellModule, 'isBuilt' | 'key'>> = {}
): ShellModule {
  return {
    key,
    label: key,
    icon: 'house',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: false,
    ...overrides,
  };
}

describe('encodeStorageSegment', () => {
  it('keeps letters and digits and escapes every other character, so the result is a plain key segment', () => {
    expect(encodeStorageSegment('abc123')).toBe('abc123');
    expect(encodeStorageSegment('user-1:a b')).toMatch(/^[A-Za-z0-9_]+$/);
  });

  it('never maps two different user ids to the same segment', () => {
    // A bare underscore must not stand for itself, or "a_b" and "a-b" would collide.
    expect(encodeStorageSegment('a_b')).not.toBe(encodeStorageSegment('a-b'));
    expect(encodeStorageSegment('a_5f_b')).not.toBe(encodeStorageSegment('a_b'));
  });
});

describe('buildSelectedWorkspaceStorageKey', () => {
  it('builds a key that SecureStore accepts and that starts with the shared prefix', () => {
    const key = buildSelectedWorkspaceStorageKey('user:1@example.test');

    expect(key.startsWith(`${SELECTED_WORKSPACE_STORAGE_PREFIX}.`)).toBe(true);
    expect(key).toMatch(/^[A-Za-z0-9._-]+$/);
  });

  it('gives each user their own key', () => {
    expect(buildSelectedWorkspaceStorageKey('user-a')).not.toBe(
      buildSelectedWorkspaceStorageKey('user-b')
    );
  });
});

describe('resolveSelectedWorkspace', () => {
  const workspaces = [ACME_WORKSPACE, GLOBEX_WORKSPACE];

  it('keeps the preferred business while it is still listed', () => {
    expect(resolveSelectedWorkspace(workspaces, GLOBEX_WORKSPACE.id)).toBe(GLOBEX_WORKSPACE);
  });

  it('falls back to the first listed business when the preferred one is gone', () => {
    expect(resolveSelectedWorkspace(workspaces, 'removed-workspace-id')).toBe(ACME_WORKSPACE);
  });

  it('picks the first business when nothing is preferred, and nothing when there are none', () => {
    expect(resolveSelectedWorkspace(workspaces, null)).toBe(ACME_WORKSPACE);
    expect(resolveSelectedWorkspace([], GLOBEX_WORKSPACE.id)).toBeUndefined();
  });
});

describe('navigation model helpers', () => {
  it('lists only built modules in the desktop sidebar, and drops a group that has none', () => {
    const groups = groupSidebarModules([
      builtModule('overview', { section: 'workspace' }),
      plannedModule('reports', { section: 'growth' }),
      builtModule('billing', { section: 'workspace' }),
    ]);

    expect(groups.map((group) => group.section)).toEqual(['workspace']);
    expect(groups[0]?.modules.map((module) => module.key)).toEqual(['overview', 'billing']);
  });

  it('puts only built primary modules on the mobile bar and omits More when its menu has no built module', () => {
    const modules: ShellModule[] = [
      builtModule('inbox', { shortLabel: 'Chat' }),
      plannedModule('orders'),
    ];

    const primary = getPrimaryTabModules(modules);
    const more = getMoreMenuModules(modules);

    expect(buildMobileNavItems(primary, more)).toEqual([
      { key: 'inbox', label: 'Chat', icon: 'house' },
    ]);
  });

  it('adds the More tab only when the More menu has a built module', () => {
    const primary = [builtModule('inbox')];
    const more = [builtModule('settings', { mobileTab: 'more' })];

    expect(buildMobileNavItems(primary, more)).toEqual([
      { key: 'inbox', label: 'inbox', icon: 'house' },
      {
        key: SHELL_MORE_KEY,
        label: 'More',
        icon: 'ellipsis',
        opensMenu: true,
        isMenuOpen: false,
      },
    ]);
  });

  it('marks the More menu button as expanded while its menu is open', () => {
    const more = [builtModule('settings', { mobileTab: 'more' })];

    expect(buildMobileNavItems([], more, true)).toEqual([
      expect.objectContaining({ key: SHELL_MORE_KEY, opensMenu: true, isMenuOpen: true }),
    ]);
  });

  it('shows the shipped navigation as More alone, because no primary module is built yet', () => {
    const primary = getPrimaryTabModules(SHELL_MODULES);
    const more = getMoreMenuModules(SHELL_MODULES);

    expect(primary).toEqual([]);
    expect(more.map((module) => module.key)).toEqual(['overview', 'settings']);
    expect(buildMobileNavItems(primary, more).map((item) => item.key)).toEqual([SHELL_MORE_KEY]);
  });

  it('finds the active module only from a built module route, never from a planned one', () => {
    const modules: ShellModule[] = [
      builtModule('overview', { href: '/home' }),
      plannedModule('orders'),
    ];

    expect(resolveActiveModuleKey(modules, '/home')).toBe('overview');
    expect(resolveActiveModuleKey(modules, '/orders')).toBeUndefined();
    expect(resolveActiveModuleKey(modules, '/')).toBeUndefined();
  });

  it('highlights More when the open screen belongs to the More menu, and nothing otherwise', () => {
    const primary = [builtModule('inbox')];
    const more = [builtModule('settings', { mobileTab: 'more' })];

    expect(resolveMobileActiveKey(primary, more, 'inbox')).toBe('inbox');
    expect(resolveMobileActiveKey(primary, more, 'settings')).toBe(SHELL_MORE_KEY);
    expect(resolveMobileActiveKey(primary, more, undefined)).toBe('');
  });
});
