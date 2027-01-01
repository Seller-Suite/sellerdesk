import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import { CustomerDirectoryScreen } from '@/customers/customerDirectoryScreen';
import type { CustomerDirectoryReader, CustomerDirectoryScope } from '@/customers/types';

import {
  TEST_CUSTOMER_ID,
  TEST_LIST_PAGE,
  TEST_ORDER_ID,
  TEST_OTHER_CUSTOMER_ID,
  TEST_SCOPE,
} from '../utils/customerFixtures';
import {
  orderHref,
  TEST_DETAIL_TWO_ORDERS,
  TEST_ORDERS_SCOPE,
  TEST_OTHER_CUSTOMER_ORDER_ID,
  TEST_OTHER_DETAIL,
  TEST_SECOND_ORDER_ID,
} from '../utils/customerRecentOrderFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

type PanelProps = { onOpenOrder?: (orderId: string) => void };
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

const listCustomers = jest.fn();
const getCustomer = jest.fn();
const navigateToOrder = jest.fn();
const reader: CustomerDirectoryReader = { listCustomers, getCustomer };
const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const SECOND_ROW = { name: 'View TEST-ONLY Ravi Buyer' };
const FIRST_ORDER_LINK = { name: /^Open order ORD-001001, New, /u };
const SECOND_ORDER_LINK = { name: /^Open order ORD-001002, Confirmed, /u };
const BACK = { name: 'Back to customers' };
let client: QueryClient;

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the directory for a scope with the order navigator and screen focus under test. */
function directory(
  scope: CustomerDirectoryScope | null,
  options: {
    navigate?: boolean;
    focused?: boolean;
    isFocused?: () => boolean;
    onAccessLost?: () => void;
  } = {}
) {
  return (
    <CustomerDirectoryScreen
      scope={scope}
      ready
      reader={reader}
      onAccessLost={options.onAccessLost}
      navigateToOrder={options.navigate === false ? undefined : navigateToOrder}
      screenFocused={options.focused ?? true}
      isScreenFocused={options.isFocused}
    />
  );
}

/** The profile panel props the last render handed over, which a native row would retain. */
function latestPanel() {
  return mockPanelRender.mock.calls.at(-1)![0] as PanelProps;
}

/** A read the test settles later. */
function deferRead<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolveRead) => (resolve = resolveRead));
  return { promise, resolve };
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

/** Opens a customer's profile and waits for its order links. */
async function openProfile(row: { name: string } = FIRST_ROW, link = FIRST_ORDER_LINK) {
  await fireEvent.press(await screen.findByRole('button', row));
  return screen.findByRole('link', link);
}

beforeEach(() => {
  jest.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  listCustomers.mockResolvedValue(TEST_LIST_PAGE);
  getCustomer.mockImplementation(async (_workspaceId: string, customerId: string) =>
    customerId === TEST_OTHER_CUSTOMER_ID ? TEST_OTHER_DETAIL : TEST_DETAIL_TWO_ORDERS
  );
});

afterEach(async () => {
  jest.restoreAllMocks();
  await setWindowWidth(750);
});

describe('what may open an order', () => {
  it('keeps recent orders as plain read-only text without a navigator', async () => {
    await render(directory(TEST_ORDERS_SCOPE, { navigate: false }), { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText(/^Order ORD-001001, New, /u)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps them plain text when the workspace does not grant orders.read, even if the server sent orders', async () => {
    await render(directory(TEST_SCOPE), { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText(/^Order ORD-001001, New, /u)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(navigateToOrder).not.toHaveBeenCalled();
  });

  it('shows no order links when the server withheld order data for the role', async () => {
    getCustomer.mockResolvedValue({ ...TEST_DETAIL_TWO_ORDERS, orders: null });
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByText('Order history is not available for your role.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('opens the existing order route with the order id only, and shows named links for both orders', async () => {
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    expect(screen.getByRole('link', SECOND_ORDER_LINK)).toBeTruthy();

    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
    const [href] = navigateToOrder.mock.calls[0]!;
    expect(href).toEqual(orderHref(TEST_SECOND_ORDER_ID));
    const serialized = JSON.stringify(href);
    for (const privateValue of [
      TEST_CUSTOMER_ID,
      TEST_ORDERS_SCOPE.workspaceId,
      TEST_ORDERS_SCOPE.userId,
      TEST_ORDERS_SCOPE.sessionId,
      'Asha',
      '0001',
    ])
      expect(serialized).not.toContain(privateValue);
  });

  it('does not open a second detail while the first is on top, and opens again after the return', async () => {
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);

    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);

    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: true }));
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(2);
  });

  it('lets a later press retry after the navigator itself threw', async () => {
    navigateToOrder.mockImplementationOnce(() => {
      throw new Error('TEST-ONLY navigation failed');
    });
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await expect(fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK))).rejects.toThrow(
      'TEST-ONLY navigation failed'
    );
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(2);
  });
});

describe('stale and retained callbacks never navigate', () => {
  it('ignores a callback retained from the first opening after A to B to A, and reads fresh', async () => {
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    const retainedFromFirstOpening = latestPanel().onOpenOrder!;

    await fireEvent.press(screen.getByRole('button', BACK));
    await openProfile(SECOND_ROW, { name: /^Open order ORD-002001, New, / });
    const retainedFromOtherCustomer = latestPanel().onOpenOrder!;
    await fireEvent.press(screen.getByRole('button', BACK));
    await openProfile();
    getCustomer.mockClear();

    await act(async () => {
      retainedFromFirstOpening(TEST_ORDER_ID);
      retainedFromOtherCustomer(TEST_OTHER_CUSTOMER_ORDER_ID);
      retainedFromOtherCustomer(TEST_ORDER_ID);
    });
    expect(navigateToOrder).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
    expect(navigateToOrder).toHaveBeenCalledWith(orderHref(TEST_ORDER_ID));
  });

  it("never opens another customer's order from this profile", async () => {
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await act(async () => {
      latestPanel().onOpenOrder!(TEST_OTHER_CUSTOMER_ORDER_ID);
      latestPanel().onOpenOrder!('../../admin');
    });
    expect(navigateToOrder).not.toHaveBeenCalled();
  });

  it('shows no order links while a cached-looking reopen is still reading, and ignores the old callback', async () => {
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    const retained = latestPanel().onOpenOrder!;
    await fireEvent.press(screen.getByRole('button', BACK));

    const slow = deferRead<typeof TEST_DETAIL_TWO_ORDERS>();
    getCustomer.mockReturnValueOnce(slow.promise);
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => retained(TEST_ORDER_ID));
    expect(navigateToOrder).not.toHaveBeenCalled();

    await act(async () => slow.resolve(TEST_DETAIL_TWO_ORDERS));
    await fireEvent.press(await screen.findByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
  });

  it('does not open while the profile is being re-read, and opens once it settles', async () => {
    await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    const slow = deferRead<typeof TEST_DETAIL_TWO_ORDERS>();
    getCustomer.mockReturnValueOnce(slow.promise);
    await act(async () => {
      void client.invalidateQueries();
    });
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).not.toHaveBeenCalled();

    await act(async () => slow.resolve(TEST_DETAIL_TWO_ORDERS));
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
  });

  it('does nothing from a retained callback once the server refuses a read, and asks for fresh authorization once', async () => {
    const onAccessLost = jest.fn();
    await render(directory(TEST_ORDERS_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    await openProfile();
    const retained = latestPanel().onOpenOrder!;
    getCustomer.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await act(async () => {
      void client.invalidateQueries();
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to customers in this workspace.'
    );
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => retained(TEST_ORDER_ID));
    expect(navigateToOrder).not.toHaveBeenCalled();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it.each<[string, CustomerDirectoryScope]>([
    ['the permission is revoked', { ...TEST_ORDERS_SCOPE, permissions: ['inbox.read'] }],
    ['the workspace changes', { ...TEST_ORDERS_SCOPE, workspaceId: 'workspace-test-2' }],
    [
      'another user signs in',
      { ...TEST_ORDERS_SCOPE, userId: 'other-user', sessionUserId: 'other-user' },
    ],
    ['the session changes', { ...TEST_ORDERS_SCOPE, sessionId: 'other-session' }],
    ['the client changes', { ...TEST_ORDERS_SCOPE, clientRevision: 1 }],
  ])('retires the visit and its callbacks when %s', async (_name, nextScope) => {
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    const retained = latestPanel().onOpenOrder!;
    await view.rerender(directory(nextScope));
    await screen.findByRole('button', FIRST_ROW);
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => retained(TEST_ORDER_ID));
    expect(navigateToOrder).not.toHaveBeenCalled();
  });

  it('refuses at dispatch when the route blurred but the rendered focus state is still true', async () => {
    let focusedNow = true;
    await render(directory(TEST_ORDERS_SCOPE, { isFocused: () => focusedNow }), {
      wrapper: Wrapper,
    });
    await openProfile();
    focusedNow = false;
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    await act(async () => latestPanel().onOpenOrder!(TEST_ORDER_ID));
    expect(navigateToOrder).not.toHaveBeenCalled();

    focusedNow = true;
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
  });

  it('never opens while the route is not focused, even from the current callback', async () => {
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    await act(async () => latestPanel().onOpenOrder!(TEST_ORDER_ID));
    expect(navigateToOrder).not.toHaveBeenCalled();
  });
});

describe.each([320, 390, 1280])('responsive order opening at %i wide', (width) => {
  beforeEach(() => setWindowWidth(width));

  it('opens an order from the profile and returns focus to that same row on web', async () => {
    const focused = trackWebFocus();
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    focused.length = 0;
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledWith(orderHref(TEST_SECOND_ORDER_ID));
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    expect(focused).toEqual([]);

    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: true }));
    expect(focused).toEqual([expect.stringMatching(/^Open order ORD-001002/u)]);
    expect(screen.getByRole('link', SECOND_ORDER_LINK)).toBeTruthy();
  });

  it('announces the profile on native when the order detail closes', async () => {
    const announce = jest
      .spyOn(ReactNative.AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    announce.mockClear();
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    expect(announce).not.toHaveBeenCalled();
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: true }));
    expect(announce).toHaveBeenCalledWith('Customer profile');
  });
});

describe('focus return is bound to the same opening', () => {
  it('does not move focus on a re-render that happens before the order screen takes over', async () => {
    const focused = trackWebFocus();
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    focused.length = 0;
    await view.rerender(directory(TEST_ORDERS_SCOPE, { onAccessLost: jest.fn() }));
    await view.rerender(directory(TEST_ORDERS_SCOPE, { onAccessLost: jest.fn() }));
    expect(focused).toEqual([]);
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    expect(navigateToOrder).toHaveBeenCalledTimes(1);
  });

  it('does not steal focus when the profile was closed while the order was open', async () => {
    const focused = trackWebFocus();
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await fireEvent.press(screen.getByRole('link', FIRST_ORDER_LINK));
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    await fireEvent.press(screen.getByRole('button', BACK));
    focused.length = 0;
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: true }));
    expect(focused).not.toContain(expect.stringMatching(/^Open order/u));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('falls back to the first profile control when the opened order is no longer listed', async () => {
    const focused = trackWebFocus();
    const view = await render(directory(TEST_ORDERS_SCOPE), { wrapper: Wrapper });
    await openProfile();
    await fireEvent.press(screen.getByRole('link', SECOND_ORDER_LINK));
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: false }));
    const onlyFirst = {
      ...TEST_DETAIL_TWO_ORDERS,
      orders: {
        ...TEST_DETAIL_TWO_ORDERS.orders!,
        recent: TEST_DETAIL_TWO_ORDERS.orders!.recent.slice(0, 1),
      },
    };
    await act(async () => {
      client.setQueryData(
        [
          'customer-directory',
          TEST_ORDERS_SCOPE.userId,
          TEST_ORDERS_SCOPE.sessionId,
          TEST_ORDERS_SCOPE.sessionUserId,
          TEST_ORDERS_SCOPE.clientRevision,
          TEST_ORDERS_SCOPE.workspaceId,
          [...TEST_ORDERS_SCOPE.permissions].sort().join(','),
          'detail',
          TEST_CUSTOMER_ID,
        ],
        onlyFirst
      );
    });
    focused.length = 0;
    await view.rerender(directory(TEST_ORDERS_SCOPE, { focused: true }));
    expect(focused).toEqual(['Back to customers']);
  });
});
