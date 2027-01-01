import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, type PropsWithChildren } from 'react';
import { Platform } from 'react-native';

import {
  PRODUCT_METADATA_ENTRY_MOUNTED,
  ProductMetadataVisitOwner,
  StagedProductMetadataEntry,
  type ProductMetadataSelection,
} from '@/catalog/productMetadataEdit/stagedProductMetadataEntry';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityReading } from '@/providers/types';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { setAppState, uuid } from '../utils/fakeInboxServer';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';

const USER = uuid(301);
const SESSION = 'synthetic-metadata-session';
const WORKSPACE = uuid(302);
const MEMBER = uuid(303);
const PRODUCT = uuid(304);
const OTHER_PRODUCT = uuid(305);
const BASE = 'https://synthetic-metadata.invalid';
const actor = { workspaceId: WORKSPACE, memberId: MEMBER, userId: USER };
const permissions = permissionsForRole(WorkspaceRole.ADMIN);
const fingerprint = [...permissions].sort().join(',');
const workspace: WorkspaceListItem = {
  id: WORKSPACE,
  name: 'Synthetic workspace',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.ADMIN,
  permissions,
};
const original = {
  id: PRODUCT,
  name: 'Original synthetic product',
  description: null,
  category: null,
  version: 1,
};
const mockPress = new Map<string, () => unknown>();
let mockFocused = true;
const mockFocusListeners = new Map<string, Set<() => void>>();
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener(type: string, callback: () => void) {
    const listeners = mockFocusListeners.get(type) ?? new Set();
    mockFocusListeners.set(type, listeners);
    listeners.add(callback);
    return () => listeners.delete(callback);
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { Pressable, Text } = jest.requireActual('react-native');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Text,
    Button: (props: { label: string; onPress?: () => unknown; disabled?: boolean }) => {
      if (props.onPress) mockPress.set(props.label, props.onPress);
      return createElement(
        Pressable,
        {
          accessibilityRole: 'button',
          accessibilityLabel: props.label,
          disabled: props.disabled,
          onPress: props.onPress,
        },
        createElement(Text, null, props.label)
      );
    },
  };
});
const session = {
  data: {
    user: { id: USER, emailVerified: true, role: 'user' },
    session: { id: SESSION, userId: USER },
  },
  isPending: false,
  isRefetching: false,
  error: null,
};

function selection(productId = PRODUCT, productVersion = 1) {
  const controller = new AbortController();
  const receipt: ProductMetadataSelection = {
    scope: { ...actor, productId },
    sessionId: SESSION,
    permissionFingerprint: fingerprint,
    productVersion,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
  };
  return { receipt, retire: () => controller.abort() };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function focus(value: boolean) {
  mockFocused = value;
  for (const listener of mockFocusListeners.get(value ? 'focus' : 'blur') ?? []) listener();
}
function setupBrowser() {
  const originalDescriptors = new Map(
    ['document', 'navigator', 'window'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ])
  );
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  const listeners = new Map<string, Set<() => void>>();
  const target = {
    addEventListener(type: string, fn: () => void) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set);
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { ...target, visibilityState: 'visible', hasFocus: () => true },
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  return () => {
    platform.restore();
    for (const [key, descriptor] of originalDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

beforeEach(() => {
  mockFocused = true;
  mockFocusListeners.clear();
  mockPress.clear();
  setAppState('active');
  onlineManager.setOnline(true);
});

async function setup({
  enabled,
  canEdit = true,
  strict = false,
  nativePort = true,
}: {
  enabled?: boolean;
  canEdit?: boolean;
  strict?: boolean;
  nativePort?: boolean;
} = {}) {
  let currentProduct = original;
  const owner = new ProductMetadataVisitOwner();
  const first = selection();
  const root = createRootSessionProofFixture(() => session);
  const getCookie = jest.fn(async () => 'TEST=actor');
  const patchResponse = jest.fn(async (product: typeof original) =>
    Response.json({ actor, product })
  );
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(BASE);
      expect(init?.cache).toBe('no-store');
      const target = /\/products\/([^/]+)\/metadata/.exec(url.pathname)?.[1];
      expect([PRODUCT, OTHER_PRODUCT]).toContain(target);
      if (init?.method === 'GET') {
        expect(url.pathname).toBe(
          '/api/workspaces/' + WORKSPACE + '/products/' + target + '/metadata/edit-readiness'
        );
        expect(url.searchParams.get('expectedUserId')).toBe(USER);
        expect(url.searchParams.get('expectedMemberId')).toBe(MEMBER);
        return Response.json({
          actor,
          product: { ...currentProduct, id: target },
          canEditMetadata: canEdit,
        });
      }
      expect(init?.method).toBe('PATCH');
      expect(url.pathname).toBe(
        '/api/workspaces/' + WORKSPACE + '/products/' + target + '/metadata'
      );
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        expectedMemberId: MEMBER,
        expectedUserId: USER,
        expectedVersion: currentProduct.version,
        name: 'Edited synthetic product',
        description: null,
        category: null,
      });
      currentProduct = { ...currentProduct, name: body.name, version: currentProduct.version + 1 };
      return patchResponse(currentProduct);
    }
  );
  const client = createApiClient(BASE, {
    fetch: transport,
    auth: { usesBrowserCookies: Platform.OS === 'web', getCookie },
  });
  const connectivityListeners = new Set<(reading: ConnectivityReading) => void>();
  const connectivity = {
    fetch: async () => ({ isConnected: true, isServiceReachable: true }),
    subscribe: (callback: (reading: ConnectivityReading) => void) => {
      connectivityListeners.add(callback);
      return () => connectivityListeners.delete(callback);
    },
  };
  const storage = { read: async () => WORKSPACE, write: async () => undefined };
  const onClose = jest.fn();
  const onRefusal = jest.fn();
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <root.Wrapper>
        <ApiClientProvider client={client}>
          <QueryProvider
            userId={USER}
            connectivity={nativePort ? connectivity : undefined}
            connectivityFallback={null}
          >
            <WorkspaceSelectionHostProvider sessionId={SESSION} client={client}>
              <WorkspaceProvider userId={USER} workspaces={[workspace]} storage={storage}>
                {children}
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </QueryProvider>
        </ApiClientProvider>
      </root.Wrapper>
    );
  }
  const entry = (selected = first.receipt, key = 'visit-1') => {
    const element = (
      <StagedProductMetadataEntry
        key={key}
        selection={selected}
        owner={owner}
        enabled={enabled}
        onClose={onClose}
        onRefusal={onRefusal}
      />
    );
    return strict ? <StrictMode>{element}</StrictMode> : element;
  };
  const view = await render(entry(), { wrapper: Wrapper });
  return {
    view,
    first,
    owner,
    entry,
    getCookie,
    transport,
    patchResponse,
    onClose,
    onRefusal,
    connectivityListeners,
    requests: (method: string) =>
      transport.mock.calls.filter(([, init]) => init?.method === method),
  };
}

async function review() {
  await screen.findByLabelText('Product name');
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'Edited synthetic product');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  return screen.getByRole('button', { name: 'Save details' });
}

it('default-off and unknown native connectivity admit no private read or mutation', async () => {
  expect(PRODUCT_METADATA_ENTRY_MOUNTED).toBe(false);
  const closed = await setup();
  expect(closed.transport).not.toHaveBeenCalled();
  await closed.view.unmount();
  const unknown = await setup({ enabled: true, nativePort: false });
  expect(unknown.transport).not.toHaveBeenCalled();
  await unknown.view.unmount();
});

it.each(['native', 'browser'])(
  'mounts actual root/selection/typed transport with gate false on %s, no PATCH or editable data',
  async (platform) => {
    const restore = platform === 'browser' ? setupBrowser() : () => undefined;
    try {
      const { view, requests } = await setup({ enabled: true, canEdit: false });
      await screen.findByText('Product editing is not available.');
      expect(screen.queryByLabelText('Product name')).toBeNull();
      expect(requests('GET').length).toBeGreaterThan(0);
      expect(requests('PATCH')).toHaveLength(0);
      await view.unmount();
    } finally {
      restore();
    }
  }
);

it('strict replay mounts and admits exactly one explicit CAS with verified result', async () => {
  const { view, requests } = await setup({ enabled: true, strict: true });
  const button = await review();
  const retained = mockPress.get('Save details')!;
  await act(async () => {
    retained();
    retained();
  });
  await screen.findByText('Product details saved.');
  expect(button).toBeTruthy();
  expect(requests('PATCH')).toHaveLength(1);
  await view.unmount();
});

it('native held credential cannot dispatch a retained confirmation after focus ABA', async () => {
  const { view, requests, getCookie } = await setup({ enabled: true });
  await review();
  const cookie = deferred<string>();
  getCookie.mockImplementationOnce(() => cookie.promise);
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  await act(async () => {
    focus(false);
    focus(true);
    cookie.resolve('TEST=late');
  });
  await waitFor(() => expect(requests('PATCH')).toHaveLength(0));
  expect(screen.queryByText('Product details saved.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save details' })).toBeNull();
  await view.unmount();
});

it('retired in-flight result is uncertain; reopening never auto-replays or infers success from equality', async () => {
  const { view, first, owner, entry, requests, patchResponse } = await setup({ enabled: true });
  const held = deferred<Response>();
  patchResponse.mockImplementationOnce(() => held.promise);
  await review();
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(requests('PATCH')).toHaveLength(1));
  await act(() => first.retire());
  const successor = selection();
  await view.rerender(entry(successor.receipt, 'visit-2'));
  await screen.findByText(/previous update has no verified outcome/i);
  expect(owner.snapshot(first.receipt.scope)?.pending).toBe(true);
  await act(async () =>
    held.resolve(
      Response.json({
        actor,
        product: { ...original, name: 'Edited synthetic product', version: 2 },
      })
    )
  );
  await waitFor(() => expect(owner.snapshot(first.receipt.scope)?.pending).toBe(false));
  expect(screen.queryByText('Product details saved.')).toBeNull();
  const before = requests('GET').length;
  await fireEvent.press(screen.getByRole('button', { name: 'Reload current details' }));
  await screen.findByLabelText('Product name');
  expect(screen.getByLabelText('Product name').props.value).toBe('Edited synthetic product');
  expect(screen.queryByText('Product details saved.')).toBeNull();
  expect(requests('GET')).toHaveLength(before + 1);
  expect(requests('PATCH')).toHaveLength(1);
  await view.unmount();
});

it('an explicit reload cannot clear a separate product uncertainty after same-component selection changes', async () => {
  const { view, first, owner, entry, requests, patchResponse } = await setup({ enabled: true });
  patchResponse.mockRejectedValueOnce(new TypeError('Synthetic lost outcome'));
  await review();
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  await screen.findByText(/outcome could not be verified/i);
  await fireEvent.press(screen.getByRole('button', { name: 'Reload current details' }));
  await screen.findByLabelText('Product name');
  const second = selection(OTHER_PRODUCT, 2);
  const token = owner.begin(second.receipt.scope)!;
  owner.settle(second.receipt.scope, token, false);
  const before = requests('GET').length;
  await act(() => first.retire());
  await view.rerender(entry(second.receipt));
  await screen.findByText(/previous update has no verified outcome/i);
  expect(requests('GET')).toHaveLength(before);
  expect(owner.snapshot(second.receipt.scope)?.token).toBe(token);
  await view.unmount();
});

it('fresh-read acknowledgment never clears a newer operation record', () => {
  const owner = new ProductMetadataVisitOwner();
  const scope = selection().receipt.scope;
  const old = owner.begin(scope)!;
  owner.settle(scope, old, false);
  const captured = owner.snapshot(scope);
  expect(owner.acknowledgeFreshRead(scope, captured)).toBe(true);
  const next = owner.begin(scope)!;
  owner.settle(scope, next, false);
  expect(owner.acknowledgeFreshRead(scope, captured)).toBe(false);
  expect(owner.snapshot(scope)?.token).toBe(next);
});
