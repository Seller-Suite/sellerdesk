import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';

import { TEST_CUSTOMER_ID, TEST_LIST_PAGE, TEST_ORDER_ID } from '../utils/customerFixtures';
import {
  orderHref,
  TEST_DETAIL_TWO_ORDERS,
  TEST_SECOND_ORDER_ID,
} from '../utils/customerRecentOrderFixtures';
import {
  blurRoute,
  focusRoute,
  mountRouteUnfocused,
  resetRouterMock,
  routerPush,
} from '../utils/customerRouterMock';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
const mockPanelRender = jest.fn();
jest.mock('@/customers/customerDetailPanel', () => {
  const actual = jest.requireActual<typeof import('@/customers/customerDetailPanel')>(
    '@/customers/customerDetailPanel'
  );
  return {
    ...actual,
    CustomerDetailPanel: (props: Parameters<typeof actual.CustomerDetailPanel>[0]) => {
      mockPanelRender(props);
      return <actual.CustomerDetailPanel {...props} />;
    },
  };
});
let mockWorkspace: { id: string; permissions: string[] } | undefined;
const mockApiClient = { synthetic: 1 };
const mockList = jest.fn();
const mockDetail = jest.fn();
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: false,
      isRefetching: false,
      error: undefined,
      data: { user: { id: 'test-user' }, session: { id: 'test-session', userId: 'test-user' } },
    }),
  },
}));
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockApiClient,
  listCustomerDirectory: (...args: unknown[]) => mockList(...args),
  getCustomerDirectoryDetail: (...args: unknown[]) => mockDetail(...args),
}));

const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const FIRST_ORDER_LINK = { name: /^Open order ORD-001001, New, /u };
const SECOND_ORDER_LINK = { name: /^Open order ORD-001002, Confirmed, /u };
let client: QueryClient;

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Sets the synthetic window size, the only layout input the directory reads. */
async function setWindowWidth(width: number) {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

/** Pretends to be web and records the label (or test id) of every element that takes focus. */
function trackWebFocus() {
  jest.replaceProperty(ReactNative.Platform, 'OS', 'web');
  const focusedLabels: unknown[] = [];
  jest.spyOn(ReactNative.View.prototype, 'focus' as never).mockImplementation(function (this: {
    props?: { accessibilityLabel?: string; testID?: string };
  }) {
    focusedLabels.push(this.props?.accessibilityLabel ?? this.props?.testID);
  } as never);
  return focusedLabels;
}

/** Opens the first customer's profile on the mounted route and waits for its order links. */
async function openProfile() {
  await render(<CustomersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
  await screen.findByRole('link', FIRST_ORDER_LINK);
}

beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  mockList.mockReset();
  mockDetail.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read', 'orders.read'] };
  mockList.mockResolvedValue(TEST_LIST_PAGE);
  mockDetail.mockResolvedValue(TEST_DETAIL_TWO_ORDERS);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await setWindowWidth(750);
});

describe.each([320, 390, 1280])('mounted Customers route at %i wide', (width) => {
  beforeEach(() => setWindowWidth(width));

  it('pushes the existing order detail route with the order id only', async () => {
    await openProfile();
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_SECOND_ORDER_ID));
    const serialized = JSON.stringify(routerPush.mock.calls);
    for (const privateValue of [
      TEST_CUSTOMER_ID,
      'workspace-test-1',
      'test-user',
      'test-session',
      'Asha',
    ])
      expect(serialized).not.toContain(privateValue);
  });

  it('returns web focus to the opened order row, once, when the route is on top again', async () => {
    const focused = trackWebFocus();
    await openProfile();
    focused.length = 0;
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    await act(async () => blurRoute());
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(focused).toEqual([]);

    await act(async () => focusRoute());
    expect(focused).toEqual([expect.stringMatching(/^Open order ORD-001001/u)]);
    await act(async () => {
      blurRoute();
      focusRoute();
    });
    expect(focused).toHaveLength(1);

    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(2);
    expect(routerPush).toHaveBeenLastCalledWith(orderHref(TEST_SECOND_ORDER_ID));
  });
});

describe('mounted Customers route focus at dispatch', () => {
  it('rejects the retained recent-order press in the same batch as leaving its profile', async () => {
    await openProfile();
    const panel = mockPanelRender.mock.calls.at(-1)![0] as {
      onBack: () => void;
      onOpenOrder: (orderId: string) => void;
    };
    await act(async () => {
      panel.onBack();
      panel.onOpenOrder(TEST_ORDER_ID);
    });
    expect(routerPush).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await fireEvent.press(await screen.findByRole('link', FIRST_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });

  it('rejects a retained order press after its exact detail cache is invalidated before commit', async () => {
    await openProfile();
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    const detail = client
      .getQueryCache()
      .findAll()
      .find(({ queryKey }) => queryKey.at(-2) === 'detail' && queryKey.at(-1) === TEST_CUSTOMER_ID);
    expect(detail).toBeDefined();
    await act(async () => {
      void client.invalidateQueries({
        queryKey: detail!.queryKey,
        exact: true,
        refetchType: 'none',
      });
      retained(TEST_ORDER_ID);
    });
    expect(routerPush).not.toHaveBeenCalled();
    await act(async () => {
      await client.refetchQueries({ queryKey: detail!.queryKey, exact: true });
    });
    await fireEvent.press(await screen.findByRole('link', FIRST_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });

  it('rejects a retained order press after a new settled cache removes that order before commit', async () => {
    await openProfile();
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    const detail = client
      .getQueryCache()
      .findAll()
      .find(({ queryKey }) => queryKey.at(-2) === 'detail' && queryKey.at(-1) === TEST_CUSTOMER_ID);
    expect(detail).toBeDefined();
    await act(async () => {
      client.setQueryData(detail!.queryKey, {
        ...TEST_DETAIL_TWO_ORDERS,
        orders: {
          ...TEST_DETAIL_TWO_ORDERS.orders!,
          recent: TEST_DETAIL_TWO_ORDERS.orders!.recent.filter(
            ({ orderId }) => orderId !== TEST_ORDER_ID
          ),
        },
      });
      retained(TEST_ORDER_ID);
    });
    expect(routerPush).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', FIRST_ORDER_LINK)).toBeNull();
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_SECOND_ORDER_ID));
  });

  it('refuses a retained press dispatched right after a blur, before the blur has re-rendered', async () => {
    await openProfile();
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    // One batch: the blur cleanup runs and the old press fires before React commits the unfocused render.
    await act(async () => {
      blurRoute();
      retained(TEST_ORDER_ID);
    });
    expect(routerPush).not.toHaveBeenCalled();
    await act(async () => focusRoute());
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });

  it('rejects the old committed callback across batched blur/refocus, then accepts a fresh press', async () => {
    await openProfile();
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    await act(async () => {
      blurRoute();
      focusRoute();
      retained(TEST_ORDER_ID);
    });
    expect(routerPush).not.toHaveBeenCalled();
    await act(async () => retained(TEST_ORDER_ID));
    expect(routerPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });

  it('restores the row and releases the order latch after a batched blur/refocus', async () => {
    const focused = trackWebFocus();
    await openProfile();
    focused.length = 0;
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    await act(async () => {
      blurRoute();
      focusRoute();
      retained(TEST_SECOND_ORDER_ID);
    });
    expect(routerPush).toHaveBeenCalledTimes(1);
    expect(focused).toEqual([expect.stringMatching(/^Open order ORD-001001/u)]);
    await act(async () => retained(TEST_SECOND_ORDER_ID));
    expect(routerPush).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(2);
    expect(routerPush).toHaveBeenLastCalledWith(orderHref(TEST_SECOND_ORDER_ID));
  });

  it('refuses a press on a route that mounted behind another screen until it is focused', async () => {
    mountRouteUnfocused();
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await fireEvent.press(await screen.findByRole('link', FIRST_ORDER_LINK));
    const retained = mockPanelRender.mock.calls.at(-1)![0].onOpenOrder as (orderId: string) => void;
    await act(async () => retained(TEST_ORDER_ID));
    expect(routerPush).not.toHaveBeenCalled();

    await act(async () => focusRoute());
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(routerPush).toHaveBeenCalledTimes(1);
  });
});

describe('mounted Customers route permissions', () => {
  it('keeps recent orders read-only text without orders.read, and never touches the router', async () => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read'] };
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText(/^Order ORD-001001, New, /u)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(routerPush).not.toHaveBeenCalled();
  });

  it('reads only the customer endpoints; opening an order adds no request of its own', async () => {
    await openProfile();
    const readsBefore = [mockList.mock.calls.length, mockDetail.mock.calls.length];
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect([mockList.mock.calls.length, mockDetail.mock.calls.length]).toEqual(readsBefore);
    expect(routerPush).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });
});
