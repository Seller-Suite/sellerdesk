import {
  SELECTED_WORKSPACE_STORAGE_PREFIX,
  SHELL_MODULES,
  SHELL_MORE_KEY,
  SWITCHER_CREATE_BUSINESS_KEY,
} from '../../src/shell/constants';
import { shellStrings } from '../../src/shell/strings';
import type {
  BuiltShellModule,
  SelectionState,
  ShellModule,
  WorkspaceSelectionStorage,
} from '../../src/shell/types';
import {
  buildBusinessMenuItems,
  buildMobileNavItems,
  buildModuleComingSoonMessage,
  buildSelectedWorkspaceStorageKey,
  encodeStorageSegment,
  getBuiltModules,
  getMoreMenuModules,
  getPrimaryTabModules,
  isBuiltModule,
  isSelectionForSignIn,
  normalizeWorkspaceId,
  resolveActiveModuleKey,
  resolveCoherentSessionId,
  resolveMobileActiveKey,
  resolveSelectedWorkspace,
  serializeSelectionStorage,
} from '../../src/shell/utils';
import { createDeferred } from '../utils/deferredPromise';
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
    mobileTab: 'primary',
    isBuilt: true,
    href: '/home',
    ...overrides,
  };
}

// A planned module: it has no route, and selecting it only says it is coming soon.
function plannedModule(
  key: string,
  overrides: Partial<Omit<ShellModule, 'isBuilt' | 'key'>> = {}
): ShellModule {
  return {
    key,
    label: key,
    icon: 'house',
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

describe('buildModuleComingSoonMessage', () => {
  it('says that the module with that label is coming soon', () => {
    expect(buildModuleComingSoonMessage('Orders')).toBe('Orders is coming soon.');
    expect(buildModuleComingSoonMessage('Invoices & Payments')).toBe(
      'Invoices & Payments is coming soon.'
    );
  });
});

describe('buildBusinessMenuItems', () => {
  it('lists each business with a check on the selected one, then Create business', () => {
    const items = buildBusinessMenuItems({
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
      selectedWorkspaceId: GLOBEX_WORKSPACE.id,
      onSelectWorkspace: jest.fn(),
      onCreateBusiness: jest.fn(),
    });

    expect(items.map((item) => item.label)).toEqual(['Acme', 'Globex', 'Create business']);
    expect(items.map((item) => item.key)).toEqual([
      ACME_WORKSPACE.id,
      GLOBEX_WORKSPACE.id,
      SWITCHER_CREATE_BUSINESS_KEY,
    ]);
    expect(items.map((item) => item.icon)).toEqual([undefined, 'check', 'plus']);
  });

  it('selects the business of its row, and runs Create business on its own row', () => {
    const onSelectWorkspace = jest.fn();
    const onCreateBusiness = jest.fn();
    const items = buildBusinessMenuItems({
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
      selectedWorkspaceId: ACME_WORKSPACE.id,
      onSelectWorkspace,
      onCreateBusiness,
    });

    items[1]?.onPress();
    items[2]?.onPress();

    expect(onSelectWorkspace).toHaveBeenCalledTimes(1);
    expect(onSelectWorkspace).toHaveBeenCalledWith(GLOBEX_WORKSPACE.id);
    expect(onCreateBusiness).toHaveBeenCalledTimes(1);
  });

  it('offers only Create business when the person has no business yet', () => {
    const items = buildBusinessMenuItems({
      workspaces: [],
      selectedWorkspaceId: '',
      onSelectWorkspace: jest.fn(),
      onCreateBusiness: jest.fn(),
    });

    expect(items.map((item) => item.label)).toEqual([shellStrings.createBusiness]);
  });
});

describe('navigation model helpers', () => {
  it('keeps built modules in declared order and skips planned ones', () => {
    const modules: ShellModule[] = [
      builtModule('overview'),
      plannedModule('reports', { mobileTab: 'more' }),
      builtModule('billing'),
    ];

    expect(getBuiltModules(modules).map((module) => module.key)).toEqual(['overview', 'billing']);
  });

  it('tells a built module from a planned one by whether it has a route', () => {
    expect(isBuiltModule(builtModule('inbox'))).toBe(true);
    expect(isBuiltModule(plannedModule('orders'))).toBe(false);
  });

  it('puts built and planned primary modules on the mobile bar, and omits More when its menu has no module', () => {
    const modules: ShellModule[] = [
      builtModule('inbox', { shortLabel: 'Chat' }),
      plannedModule('orders'),
    ];

    const primary = getPrimaryTabModules(modules);
    const more = getMoreMenuModules(modules);

    expect(buildMobileNavItems(primary, more)).toEqual([
      { key: 'inbox', label: 'Chat', icon: 'house' },
      { key: 'orders', label: 'orders', icon: 'house' },
    ]);
  });

  it('adds the More tab only when the More menu has a module', () => {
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

  it('lists the shipped primary tabs, built or planned, and puts the rest in More', () => {
    const primary = getPrimaryTabModules(SHELL_MODULES);
    const more = getMoreMenuModules(SHELL_MODULES);

    expect(primary.map((module) => module.key)).toEqual([
      'inbox',
      'orders',
      'products',
      'customers',
    ]);
    expect(more.map((module) => module.key)).toEqual([
      'overview',
      'inventory',
      'invoices',
      'automations',
      'reports',
      'settings',
    ]);
  });

  it('builds the shipped mobile bar as the four primary tabs followed by More', () => {
    const items = buildMobileNavItems(
      getPrimaryTabModules(SHELL_MODULES),
      getMoreMenuModules(SHELL_MODULES)
    );

    expect(items).toEqual([
      { key: 'inbox', label: 'Inbox', icon: 'messageCircle' },
      { key: 'orders', label: 'Orders', icon: 'package' },
      { key: 'products', label: 'Products', icon: 'layers' },
      { key: 'customers', label: 'Customers', icon: 'users' },
      {
        key: SHELL_MORE_KEY,
        label: 'More',
        icon: 'ellipsis',
        opensMenu: true,
        isMenuOpen: false,
      },
    ]);
  });

  it('gives only the built shipped modules a route, and gives planned ones none', () => {
    expect(getBuiltModules(SHELL_MODULES).map((module) => module.key)).toEqual([
      'overview',
      'inbox',
      'orders',
      'products',
      'inventory',
      'customers',
      'reports',
      'settings',
    ]);
    expect(
      SHELL_MODULES.filter((module) => !module.isBuilt).every((module) => !('href' in module))
    ).toBe(true);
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

  it('maps the shipped built routes to their modules, and no planned route to one', () => {
    expect(resolveActiveModuleKey(SHELL_MODULES, '/home')).toBe('overview');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/inbox')).toBe('inbox');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/settings')).toBe('settings');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/account-settings')).toBe('settings');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/orders')).toBe('orders');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/products')).toBe('products');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/inventory')).toBe('inventory');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/reports')).toBe('reports');
  });

  it('keeps a module active on the screens below its route, matching whole path segments only', () => {
    expect(resolveActiveModuleKey(SHELL_MODULES, '/orders/o-1')).toBe('orders');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/orders/o-1/')).toBe('orders');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/orders/')).toBe('orders');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/ordersx')).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '/ordersx/o-1')).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '/order')).toBeUndefined();
  });

  it('prefers the longest matching route when one built module sits below another', () => {
    const modules: ShellModule[] = [
      builtModule('orders', { href: '/orders' }),
      builtModule('returns', { href: '/orders/returns' }),
    ];

    expect(resolveActiveModuleKey(modules, '/orders/o-1')).toBe('orders');
    expect(resolveActiveModuleKey(modules, '/orders/returns')).toBe('returns');
    expect(resolveActiveModuleKey(modules, '/orders/returns/r-1')).toBe('returns');
  });

  it('keeps the settings module active on the members and business settings screens, by key rather than route', () => {
    expect(resolveActiveModuleKey(SHELL_MODULES, '/members')).toBe('settings');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/members/')).toBe('settings');
    expect(resolveActiveModuleKey(SHELL_MODULES, '/business-settings')).toBe('settings');

    const movedSettings: ShellModule[] = [builtModule('settings', { href: '/home' })];
    expect(resolveActiveModuleKey(movedSettings, '/members')).toBe('settings');
  });

  it('names no module for these screens when the owning module is planned or absent, or for an unknown path', () => {
    expect(resolveActiveModuleKey([plannedModule('settings')], '/members')).toBeUndefined();
    expect(
      resolveActiveModuleKey([builtModule('inbox', { href: '/inbox' })], '/members')
    ).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '/members-x')).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '/unknown/screen')).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '/')).toBeUndefined();
    expect(resolveActiveModuleKey(SHELL_MODULES, '')).toBeUndefined();
  });

  it('highlights More when the open screen belongs to the More menu, and nothing otherwise', () => {
    const primary = [builtModule('inbox')];
    const more = [builtModule('settings', { mobileTab: 'more' })];

    expect(resolveMobileActiveKey(primary, more, 'inbox')).toBe('inbox');
    expect(resolveMobileActiveKey(primary, more, 'settings')).toBe(SHELL_MORE_KEY);
    expect(resolveMobileActiveKey(primary, more, undefined)).toBe('');
  });

  it('highlights the shipped Inbox tab on the inbox screen, and More on the settings screen', () => {
    const primary = getPrimaryTabModules(SHELL_MODULES);
    const more = getMoreMenuModules(SHELL_MODULES);

    expect(resolveMobileActiveKey(primary, more, 'inbox')).toBe('inbox');
    expect(resolveMobileActiveKey(primary, more, 'settings')).toBe(SHELL_MORE_KEY);
  });
});

describe('normalizeWorkspaceId', () => {
  it('keeps a non-empty string and treats anything else as nothing saved', () => {
    expect(normalizeWorkspaceId(ACME_WORKSPACE.id)).toBe(ACME_WORKSPACE.id);
    expect(normalizeWorkspaceId('')).toBeNull();
    expect(normalizeWorkspaceId(null)).toBeNull();
    expect(normalizeWorkspaceId(undefined)).toBeNull();
    expect(normalizeWorkspaceId(42)).toBeNull();
    expect(normalizeWorkspaceId({ id: ACME_WORKSPACE.id })).toBeNull();
  });
});

describe('serializeSelectionStorage', () => {
  const KEY = buildSelectedWorkspaceStorageKey('user-seller-1');
  const OTHER_KEY = buildSelectedWorkspaceStorageKey('user-other-2');

  it('passes the key and the raw business id through unchanged, so older builds read the same value', async () => {
    const values = new Map<string, string>();
    const storage: WorkspaceSelectionStorage = {
      read: jest.fn(async (storageKey) => values.get(storageKey) ?? null),
      write: jest.fn(async (storageKey, workspaceId) => {
        values.set(storageKey, workspaceId);
      }),
    };
    const serialized = serializeSelectionStorage(storage);

    await serialized.write(KEY, ACME_WORKSPACE.id);

    expect(storage.write).toHaveBeenCalledWith(KEY, ACME_WORKSPACE.id);
    expect(values.get(KEY)).toBe(ACME_WORKSPACE.id);
    await expect(serialized.read(KEY)).resolves.toBe(ACME_WORKSPACE.id);
    expect(storage.read).toHaveBeenCalledWith(KEY);
  });

  it('returns the same queue for the same storage, and a separate one for another storage', () => {
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: async () => undefined,
    };
    const anotherStorage: WorkspaceSelectionStorage = { ...storage };

    expect(serializeSelectionStorage(storage)).toBe(serializeSelectionStorage(storage));
    expect(serializeSelectionStorage(anotherStorage)).not.toBe(serializeSelectionStorage(storage));
  });

  it('lets the last write land last even when an earlier write is slow', async () => {
    const landed: string[] = [];
    const firstWrite = createDeferred<void>();
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: jest.fn(async (_storageKey, workspaceId) => {
        if (workspaceId === ACME_WORKSPACE.id) await firstWrite.promise;
        landed.push(workspaceId);
      }),
    };
    const serialized = serializeSelectionStorage(storage);

    const first = serialized.write(KEY, ACME_WORKSPACE.id);
    const second = serialized.write(KEY, GLOBEX_WORKSPACE.id);
    await Promise.resolve();
    // The second write has not even started while the first is open.
    expect(storage.write).toHaveBeenCalledTimes(1);

    firstWrite.resolve();
    await Promise.all([first, second]);

    expect(landed).toEqual([ACME_WORKSPACE.id, GLOBEX_WORKSPACE.id]);
  });

  it('makes a read wait for the writes made before it, so it sees the latest saved value', async () => {
    const values = new Map<string, string>();
    const slowWrite = createDeferred<void>();
    const storage: WorkspaceSelectionStorage = {
      read: async (storageKey) => values.get(storageKey) ?? null,
      write: async (storageKey, workspaceId) => {
        await slowWrite.promise;
        values.set(storageKey, workspaceId);
      },
    };
    const serialized = serializeSelectionStorage(storage);

    void serialized.write(KEY, GLOBEX_WORKSPACE.id);
    const read = serialized.read(KEY);
    slowWrite.resolve();

    await expect(read).resolves.toBe(GLOBEX_WORKSPACE.id);
  });

  it('keeps the queue moving after a failed write, and reports the failure to that caller only', async () => {
    const writes: string[] = [];
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: jest.fn(async (_storageKey, workspaceId) => {
        if (workspaceId === ACME_WORKSPACE.id) throw new Error('keychain locked');
        writes.push(workspaceId);
      }),
    };
    const serialized = serializeSelectionStorage(storage);

    const failed = serialized.write(KEY, ACME_WORKSPACE.id);
    const next = serialized.write(KEY, GLOBEX_WORKSPACE.id);

    await expect(failed).rejects.toThrow('keychain locked');
    await expect(next).resolves.toBeUndefined();
    expect(writes).toEqual([GLOBEX_WORKSPACE.id]);
  });

  it('does not make a read wait for another read', async () => {
    const firstRead = createDeferred<string | null>();
    let readCount = 0;
    const storage: WorkspaceSelectionStorage = {
      read: jest.fn(async () => {
        readCount += 1;
        return readCount === 1 ? firstRead.promise : GLOBEX_WORKSPACE.id;
      }),
      write: async () => undefined,
    };
    const serialized = serializeSelectionStorage(storage);

    const hungRead = serialized.read(KEY);
    await expect(serialized.read(KEY)).resolves.toBe(GLOBEX_WORKSPACE.id);

    firstRead.resolve(null);
    await hungRead;
  });

  it('turns a synchronous storage failure into a rejection instead of throwing', async () => {
    const storage: WorkspaceSelectionStorage = {
      read: () => {
        throw new Error('no keychain');
      },
      write: async () => undefined,
    };

    await expect(serializeSelectionStorage(storage).read(KEY)).rejects.toThrow('no keychain');
  });

  it('does not make one key wait for another key', async () => {
    const slowWrite = createDeferred<void>();
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: jest.fn(async (storageKey) => {
        if (storageKey === KEY) await slowWrite.promise;
      }),
    };
    const serialized = serializeSelectionStorage(storage);

    void serialized.write(KEY, ACME_WORKSPACE.id);
    await serialized.write(OTHER_KEY, GLOBEX_WORKSPACE.id);

    expect(storage.write).toHaveBeenCalledWith(OTHER_KEY, GLOBEX_WORKSPACE.id);
    slowWrite.resolve();
  });
});

describe('resolveCoherentSessionId', () => {
  it('names the session only when it belongs to the signed-in user', () => {
    expect(
      resolveCoherentSessionId({
        user: { id: 'user-1' },
        session: { id: 'session-1', userId: 'user-1' },
      })
    ).toBe('session-1');
  });

  it.each([
    ['no data', null],
    ['no user', { session: { id: 'session-1', userId: 'user-1' } }],
    ['no session', { user: { id: 'user-1' } }],
    ['a session without an id', { user: { id: 'user-1' }, session: { userId: 'user-1' } }],
    [
      'a session of another user',
      { user: { id: 'user-1' }, session: { id: 'session-1', userId: 'user-2' } },
    ],
    ['an empty user id', { user: { id: '' }, session: { id: 'session-1', userId: '' } }],
  ])('has no coherent session for %s', (_label, data) => {
    expect(resolveCoherentSessionId(data)).toBeUndefined();
  });
});

describe('isSelectionForSignIn', () => {
  const client = {};
  const selection: SelectionState = {
    userId: 'user-1',
    sessionId: 'session-1',
    client,
    generation: 0,
    workspaceId: null,
    isLoaded: false,
  };

  it('holds only for the same user, session and client', () => {
    expect(isSelectionForSignIn(selection, 'user-1', { sessionId: 'session-1', client })).toBe(
      true
    );
    expect(isSelectionForSignIn(selection, 'user-2', { sessionId: 'session-1', client })).toBe(
      false
    );
    expect(isSelectionForSignIn(selection, 'user-1', { sessionId: 'session-2', client })).toBe(
      false
    );
    expect(isSelectionForSignIn(selection, 'user-1', { sessionId: 'session-1', client: {} })).toBe(
      false
    );
    expect(isSelectionForSignIn(selection, 'user-1', null)).toBe(false);
  });

  it('treats no host as no session and no client', () => {
    const unboundSelection = { ...selection, sessionId: undefined, client: undefined };

    expect(isSelectionForSignIn(unboundSelection, 'user-1', null)).toBe(true);
  });
});

describe('serializeSelectionStorage guarded writes', () => {
  const KEY = buildSelectedWorkspaceStorageKey('user-seller-1');

  it('checks the guard when the write’s turn comes, not only when it is queued', async () => {
    const firstWrite = createDeferred<void>();
    const writes: string[] = [];
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: jest.fn(async (_storageKey, workspaceId) => {
        if (workspaceId === ACME_WORKSPACE.id) await firstWrite.promise;
        writes.push(workspaceId);
      }),
    };
    const serialized = serializeSelectionStorage(storage);
    let isCurrent = true;

    const first = serialized.writeIfCurrent(KEY, ACME_WORKSPACE.id, () => true);
    const second = serialized.writeIfCurrent(KEY, GLOBEX_WORKSPACE.id, () => isCurrent);
    isCurrent = false;
    firstWrite.resolve();

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    expect(writes).toEqual([ACME_WORKSPACE.id]);
    expect(storage.write).toHaveBeenCalledTimes(1);
  });

  it('keeps the order of the writes that are still current', async () => {
    const writes: string[] = [];
    const storage: WorkspaceSelectionStorage = {
      read: async () => null,
      write: async (_storageKey, workspaceId) => {
        writes.push(workspaceId);
      },
    };
    const serialized = serializeSelectionStorage(storage);

    await Promise.all([
      serialized.writeIfCurrent(KEY, ACME_WORKSPACE.id, () => true),
      serialized.writeIfCurrent(KEY, GLOBEX_WORKSPACE.id, () => true),
    ]);

    expect(writes).toEqual([ACME_WORKSPACE.id, GLOBEX_WORKSPACE.id]);
  });

  it('does not touch storage when the guard is already false at the queue', async () => {
    const storage: WorkspaceSelectionStorage = { read: async () => null, write: jest.fn() };

    await expect(
      serializeSelectionStorage(storage).writeIfCurrent(KEY, ACME_WORKSPACE.id, () => false)
    ).resolves.toBe(false);

    expect(storage.write).not.toHaveBeenCalled();
  });
});
