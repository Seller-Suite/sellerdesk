// Accessibility acceptance for the mounted Orders route and the order detail it opens: accessible names, roles and states,
// the supported keyboard handlers, dialogs, and the loading, error, empty and refusal states, at wide and narrow widths.
// It runs the real route entrypoints over a synthetic typed transport. React Native Testing Library reads the accessibility
// props the components declare; it is not a screen reader, a browser or a device, and it cannot prove focus order or contrast.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';
import {
  ORDERS_SEARCH_DESKTOP_MIN_WIDTH,
  ORDERS_SEARCH_LABELS,
} from '@/orders/ordersSearch/constants';

import {
  READ_ONLY_PERMISSIONS,
  buildWorkspaces,
  createSessionHarness,
  createSyntheticApi,
  failure,
  hasAccessibleName,
  neverResolves,
  type SessionControls,
  type SyntheticApi,
} from '../../utils/accessibilityRoutes';
import { installFakeBrowser, modalPropsAround } from '../../utils/fakeBrowser';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';
import { buildWindow } from '../../utils/quickEditFixtures';

const mockUserId = 'TEST-ONLY user';
let mockSessionId: string | undefined = 'TEST-ONLY session';
const mockSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: { id: mockUserId },
    session: mockSessionId ? { id: mockSessionId, userId: mockUserId } : undefined,
  },
});
const mockAtom = createMirroredSessionAtom(mockSession);
jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));
jest.mock('@/orders/createOrderEntry/connection', () => ({
  ...jest.requireActual('@/orders/createOrderEntry/connection'),
  createOrderConnectionProof: jest.requireActual('../../utils/connectionFixture').routeConnection
    .proof,
}));

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession(),
    $store: {
      atoms: {
        get session() {
          return mockAtom.atom;
        },
      },
    },
  },
}));

const STATUS_TRIGGER = 'Order status ORD-000101, currently Shipped';
const OPEN_ORDER = 'Open order ORD-000101';
const STATUS_FILTERS = [
  'New',
  'Confirmed',
  'Processing',
  'Shipped',
  'Delivered',
  'Cancelled',
  'Returned',
];

let api: SyntheticApi;
let controls: SessionControls;
let SessionWrapper: ReturnType<typeof createSessionHarness>['SessionWrapper'];
let queryClient: ReturnType<typeof createSessionHarness>['queryClient'];

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  mockSessionId = 'TEST-ONLY session';
  api = createSyntheticApi();
  ({ SessionWrapper, queryClient, controls } = createSessionHarness(api, READ_ONLY_PERMISSIONS, {
    read: mockSession,
    sessionId: () => mockSessionId,
  }));
});
afterEach(() => {
  // Every journey is read-only and every request was one a typed fixture serves.
  expect(api.requests().filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(api.state.unexpected).toEqual([]);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

/** Renders the Orders route and waits for the seeded order row, which proves the list finished loading. */
async function renderOrders() {
  await render(<OrdersRoute />, { wrapper: SessionWrapper });
  return screen.findByRole('button', { name: OPEN_ORDER });
}

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Orders route accessibility, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('names every control, marks the selected filter, and keeps each row free of nested buttons', async () => {
    const openButton = await renderOrders();

    expect(screen.getByRole('header', { name: 'Orders' })).toBeOnTheScreen();
    // The accessible name is the same at every width; only the visible placeholder adapts, as the landing search defines.
    expect(screen.getByLabelText('Search orders')).toHaveProp(
      'placeholder',
      width >= ORDERS_SEARCH_DESKTOP_MIN_WIDTH
        ? ORDERS_SEARCH_LABELS.placeholder.desktop
        : ORDERS_SEARCH_LABELS.placeholder.narrow
    );
    expect(screen.getByRole('button', { name: 'Find order' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeOnTheScreen();

    // Exactly one status filter is selected, and it says so through its state rather than only its colour.
    expect(screen.getByRole('button', { name: 'All', selected: true })).toBeOnTheScreen();
    for (const name of STATUS_FILTERS) {
      expect(screen.getByRole('button', { name, selected: false })).toBeOnTheScreen();
    }
    expect(screen.getByRole('button', { name: 'To confirm', selected: false })).toBeOnTheScreen();

    // The open-order control and the status menu trigger are siblings, so no button sits inside another.
    expect(within(openButton).queryAllByRole('button')).toEqual([]);
    expect(screen.getByRole('button', { name: STATUS_TRIGGER, expanded: false })).toBeOnTheScreen();

    for (const button of screen.getAllByRole('button')) {
      expect(hasAccessibleName(button)).toBe(true);
    }
  });

  it('moves the selected state with the pressed filter, and a queue and a status never stay selected together', async () => {
    await renderOrders();

    await fireEvent.press(screen.getByRole('button', { name: 'Shipped' }));
    expect(
      await screen.findByRole('button', { name: 'Shipped', selected: true })
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'All', selected: false })).toBeOnTheScreen();
    await waitFor(() =>
      expect(Object.fromEntries(api.requestsTo('orders').at(-1)!.url.searchParams)).toMatchObject({
        status: 'shipped',
      })
    );

    await fireEvent.press(screen.getByRole('button', { name: 'To confirm' }));
    expect(
      await screen.findByRole('button', { name: 'To confirm', selected: true })
    ).toBeOnTheScreen();
    for (const name of ['All', ...STATUS_FILTERS]) {
      expect(screen.getByRole('button', { name, selected: false })).toBeOnTheScreen();
    }

    // Pressing the selected queue again clears it and returns the status filter to All.
    await fireEvent.press(screen.getByRole('button', { name: 'To confirm' }));
    expect(await screen.findByRole('button', { name: 'All', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'To confirm', selected: false })).toBeOnTheScreen();
  });

  it('announces an invalid search as an alert, marks the field invalid and disables the submit without sending a request', async () => {
    await renderOrders();
    const search = screen.getByLabelText('Search orders');
    const find = screen.getByRole('button', { name: 'Find order' });
    expect(search).not.toHaveProp('accessibilityHint');

    await fireEvent.changeText(search, 'ab');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter at least three letters or digits.'
    );
    expect(screen.getByLabelText('Search orders')).toHaveProp('accessibilityHint', 'Invalid entry');
    expect(find).toBeDisabled();
    expect(find.props.accessibilityState).toMatchObject({ disabled: true });
    const before = api.requests().length;
    await fireEvent.press(find);
    expect(api.requests()).toHaveLength(before);

    await fireEvent.changeText(search, 'ORD');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Search orders')).not.toHaveProp('accessibilityHint');
    expect(screen.getByRole('button', { name: 'Find order' })).not.toBeDisabled();
  });

  it('keeps the controls reachable while the list loads and shows no row, empty state or alert', async () => {
    api.state.override = ({ route }) => (route === 'orders' ? neverResolves() : undefined);
    await render(<OrdersRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Orders' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search orders')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'All', selected: true })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: OPEN_ORDER })).toBeNull();
    expect(screen.queryByText('No orders yet')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces a failed read as an alert with a named retry, never as an empty list, and recovers', async () => {
    api.state.override = ({ route }) => (route === 'orders' ? failure(500) : undefined);
    await render(<OrdersRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load orders.');
    expect(screen.queryByText('No orders yet')).toBeNull();
    expect(screen.queryByRole('button', { name: OPEN_ORDER })).toBeNull();

    api.state.override = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: OPEN_ORDER })).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('tells an empty workspace from an empty filter result, in words and not only layout', async () => {
    api.state.orders = [];
    await render(<OrdersRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
    expect(screen.getByText('Orders will appear here when they are recorded.')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Cancelled' }));
    expect(await screen.findByText('No matching orders')).toBeOnTheScreen();
    expect(screen.getByText('Try a different search, status or queue.')).toBeOnTheScreen();
    expect(screen.queryByText('No orders yet')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'All' }));
    expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
  });

  it('opens an order whose first heading is its title, with every step disabled, explained and named', async () => {
    await fireEvent.press(await renderOrders());

    expect(await screen.findByRole('header', { name: 'Order ORD-000101' })).toBeOnTheScreen();
    // The order title is the first heading a screen reader meets, whichever layout orders the sections.
    expect(screen.getAllByRole('header')[0]).toHaveTextContent('Order ORD-000101');
    expect(screen.getByRole('button', { name: 'Back to orders' })).toBeOnTheScreen();

    const note = screen.getByTestId('order-step-role-note');
    const steps = screen
      .getAllByTestId(/^order-action-[a-z]/)
      .filter((node) => !/success|error/.test(String(node.props.testID)));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(step).toBeDisabled();
      expect(step.props.accessibilityState).toMatchObject({ disabled: true });
      // The reason a step is unavailable is spoken with the step, and matches the note shown beside them.
      expect(step.props.accessibilityHint).toBe('Your role cannot take this step.');
    }
    expect(note).toHaveTextContent('Your role cannot take this step.');

    for (const button of screen.getAllByRole('button')) {
      expect(hasAccessibleName(button)).toBe(true);
    }
  });

  it('shows busy progress indicators and a labelled loading region while the detail loads, with no heading or alert', async () => {
    api.state.override = ({ route }) => (route.startsWith('orders/') ? neverResolves() : undefined);
    await fireEvent.press(await renderOrders());

    // The region declares one name and role; the accessible skeleton rows inside it are what native assistive technology reaches.
    const region = await screen.findByTestId('order-detail-loading');
    expect(region).toHaveProp('accessibilityLabel', 'Loading order');
    expect(region).toHaveProp('accessibilityRole', 'progressbar');
    const indicators = screen.getAllByRole('progressbar', { name: 'Loading' });
    expect(indicators.length).toBeGreaterThan(0);
    for (const indicator of indicators) {
      expect(indicator.props.accessibilityState).toMatchObject({ busy: true });
    }
    expect(screen.queryByRole('header', { name: 'Order ORD-000101' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces a transient detail failure with a titled message and a named retry, then recovers', async () => {
    api.state.override = ({ route }) => (route.startsWith('orders/') ? failure(500) : undefined);
    await fireEvent.press(await renderOrders());

    expect(
      await screen.findByRole('header', { name: 'We could not load this order' })
    ).toBeOnTheScreen();
    expect(screen.queryByRole('progressbar')).toBeNull();

    api.state.override = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('header', { name: 'Order ORD-000101' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'We could not load this order' })).toBeNull();
  });

  it('offers a named way back from a missing order, which returns to a usable list', async () => {
    api.state.override = ({ route }) =>
      route === `orders/${api.state.orders[0]!.id}` ? failure(404, 'not_found') : undefined;
    await fireEvent.press(await renderOrders());

    expect(await screen.findByRole('header', { name: 'Order not found' })).toBeOnTheScreen();
    api.state.override = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', { name: OPEN_ORDER })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Orders' })).toBeOnTheScreen();
  });

  it('opens the status menu as a labelled modal sheet whose native back request closes it', async () => {
    await renderOrders();
    await fireEvent.press(screen.getByRole('button', { name: STATUS_TRIGGER }));

    expect(screen.getByRole('button', { name: STATUS_TRIGGER, expanded: true })).toBeOnTheScreen();
    const sheet = screen.getByLabelText('Order ORD-000101 status');
    expect(sheet).toHaveProp('accessibilityViewIsModal', true);
    expect(screen.getByRole('header', { name: 'Order ORD-000101 status' })).toBeOnTheScreen();
    expect(screen.getByRole('menuitem', { name: 'Open order details' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Close' })).toBeOnTheScreen();

    // Android hardware back and the web Escape key both reach the modal as this one request.
    await act(async () => (modalPropsAround(sheet).onRequestClose as () => void)());
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(screen.getByRole('button', { name: STATUS_TRIGGER, expanded: false })).toBeOnTheScreen();
    expect(api.requestsTo(`orders/${api.state.orders[0]!.id}`)).toHaveLength(0);

    // The labelled Close control dismisses the same sheet.
    await fireEvent.press(screen.getByRole('button', { name: STATUS_TRIGGER }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('menuitem')).toBeNull();
  });
});

describe('Orders route keyboard on web', () => {
  let browser: ReturnType<typeof installFakeBrowser>;
  beforeEach(() => {
    browser = installFakeBrowser();
    Dimensions.set(buildWindow(1280));
  });
  afterEach(async () => {
    // Unmount while the fake document still exists, so effect cleanups can release their listeners.
    await act(async () => cleanup());
    browser.restore();
  });

  it('runs a status menu item with Space and closes the open menu with Escape, releasing its key listener', async () => {
    await renderOrders();
    await fireEvent.press(screen.getByRole('button', { name: STATUS_TRIGGER }));

    // On a wide web window the menu is an inline labelled menu, not a sheet.
    const menu = screen.getByTestId('menu-items');
    expect(menu).toHaveProp('accessibilityRole', 'menu');
    expect(menu).toHaveProp('accessibilityLabel', 'Order ORD-000101 status');
    expect(screen.queryByTestId('bottom-sheet-surface')).toBeNull();
    expect(browser.keydownListenerCount()).toBe(1);

    await act(async () => browser.pressKey('Escape'));
    expect(screen.queryByTestId('menu-items')).toBeNull();
    expect(screen.getByRole('button', { name: STATUS_TRIGGER, expanded: false })).toBeOnTheScreen();
    expect(browser.keydownListenerCount()).toBe(0);

    await fireEvent.press(screen.getByRole('button', { name: STATUS_TRIGGER }));
    const preventDefault = jest.fn();
    await fireEvent(screen.getByRole('menuitem', { name: 'Open order details' }), 'keyDown', {
      nativeEvent: { key: ' ' },
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(await screen.findByRole('header', { name: 'Order ORD-000101' })).toBeOnTheScreen();
  });
});

describe('Orders route stale access removal', () => {
  beforeEach(() => Dimensions.set(buildWindow(390)));

  it('removes an open order and its private text the moment the order permission is revoked', async () => {
    await fireEvent.press(await renderOrders());
    expect(await screen.findByText('TEST-ONLY Recipient')).toBeOnTheScreen();
    const requestsBefore = api.requests().length;

    await act(async () => controls.setWorkspaces(buildWorkspaces(['products.read'])));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to orders in this workspace.'
    );
    expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
    expect(screen.queryByRole('header', { name: 'Order ORD-000101' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to orders' })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.requests()).toHaveLength(requestsBefore);
  });

  it('removes the list rows and controls while the session is gone, and sends nothing until it returns', async () => {
    await renderOrders();
    const requestsBefore = api.requests().length;

    mockSessionId = undefined;
    await act(async () => controls.setWorkspaces(buildWorkspaces(READ_ONLY_PERMISSIONS)));

    expect(await screen.findByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: OPEN_ORDER })).toBeNull();
    expect(screen.queryByLabelText('Search orders')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.requests()).toHaveLength(requestsBefore);

    mockSessionId = 'TEST-ONLY session 2';
    await act(async () => controls.setWorkspaces(buildWorkspaces(READ_ONLY_PERMISSIONS)));
    expect(await screen.findByRole('button', { name: OPEN_ORDER })).toBeOnTheScreen();
  });
});
