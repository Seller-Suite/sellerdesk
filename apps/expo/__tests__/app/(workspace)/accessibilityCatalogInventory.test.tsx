// Accessibility acceptance for the mounted Products and Inventory routes, including the stock history they open: accessible
// names, roles and states, the supported keyboard handlers, the variant details sheet, and the loading, error, empty and
// refusal states, at wide and narrow widths. It runs the real route entrypoints over a synthetic typed transport. React Native
// Testing Library reads the accessibility props the components declare; it is not a screen reader, a browser or a device.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react-native';
import { AppState, Dimensions } from 'react-native';
import type { NativeConnectionProof } from '@/providers/types';

import InventoryRoute from '@/app/(workspace)/inventory';
import ProductsRoute from '@/app/(workspace)/products';
import { catalogFixtureNavigation as mockFixtureNavigation } from '../../utils/catalogReadAuthorityFixture';

import {
  READ_ONLY_PERMISSIONS,
  buildWorkspaces,
  createAccessibilityNativeConnection,
  createSessionHarness,
  createSyntheticApi,
  failure,
  hasAccessibleName,
  neverResolves,
  type SessionControls,
  type SyntheticApi,
} from '../../utils/accessibilityRoutes';
import { installFakeBrowser, modalPropsAround } from '../../utils/fakeBrowser';
import { buildWindow } from '../../utils/quickEditFixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
// These accessibility journeys explicitly supply the same positive native source and focus
// that the app's route receives. The actual admission and selection controllers remain mounted.
let mockNativeConnection: NativeConnectionProof | null;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeConnection,
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useNavigation: () => mockFixtureNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));

const mockSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: { id: 'TEST-ONLY user', emailVerified: true },
    session: { id: 'TEST-ONLY session', userId: 'TEST-ONLY user' },
  },
});
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession(),
    $store: { atoms: { session: { get: () => mockSession(), listen: () => () => undefined } } },
  },
}));

const PRODUCT_ROW = 'View variants for TEST-ONLY Linen shirt';
const IN_STOCK_ROW =
  'TEST-ONLY Linen shirt, Blue / M. On hand 9, reserved 4, available 5, SKU: LIN-BLU-M';
const OUT_OF_STOCK_ROW =
  'TEST-ONLY Linen shirt, Red / L. On hand 0, reserved 0, available 0, SKU: LIN-RED-L';
const INVENTORY_DENIED = 'You do not have access to inventory in this workspace.';
const PRODUCTS_DENIED = 'You do not have access to products in this workspace.';

let api: SyntheticApi;
let controls: SessionControls;
let SessionWrapper: ReturnType<typeof createSessionHarness>['SessionWrapper'];
let queryClient: ReturnType<typeof createSessionHarness>['queryClient'];
let nativeConnection: ReturnType<typeof createAccessibilityNativeConnection>;

const appStateBefore = AppState.currentState;
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  AppState.currentState = 'active';
  jest.clearAllMocks();
  api = createSyntheticApi();
  nativeConnection = createAccessibilityNativeConnection();
  mockNativeConnection = nativeConnection.proof;
  nativeConnection.start('active');
  ({ SessionWrapper, queryClient, controls } = createSessionHarness(api, READ_ONLY_PERMISSIONS, {
    read: mockSession,
    sessionId: () => mockSession().data.session.id,
  }));
});
afterEach(() => {
  AppState.currentState = appStateBefore;
  // Every journey is read-only and every request was one a typed fixture serves.
  expect(api.requests().filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(api.state.unexpected).toEqual([]);
  queryClient.clear();
  nativeConnection.stop();
  mockNativeConnection = null;
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

/** Renders the Products route and waits for the seeded product row. */
async function renderProducts() {
  await render(<ProductsRoute />, { wrapper: SessionWrapper });
  return screen.findByRole('button', { name: PRODUCT_ROW });
}

/** Renders the Inventory route and waits for the seeded in-stock variant row. */
async function renderInventory() {
  await render(<InventoryRoute />, { wrapper: SessionWrapper });
  return screen.findByRole('button', { name: IN_STOCK_ROW });
}

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Products route accessibility, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('names every control and row, and offers no Add Product entry to a read-only member', async () => {
    await renderProducts();

    expect(screen.getByRole('header', { name: 'Products' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search products or SKU')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Search' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    for (const button of screen.getAllByRole('button')) {
      expect(hasAccessibleName(button)).toBe(true);
    }
  });

  it('announces an unsupported search character as an alert and blocks the submit without a request', async () => {
    await renderProducts();
    const search = screen.getByLabelText('Search products or SKU');
    const before = api.requests().length;

    await fireEvent.changeText(search, 'bad\0text');

    expect(await screen.findByRole('alert')).toHaveTextContent('Remove unsupported characters.');
    expect(screen.getByLabelText('Search products or SKU')).toHaveProp(
      'accessibilityHint',
      'Invalid entry'
    );
    const searchButton = screen.getByRole('button', { name: 'Search' });
    expect(searchButton).toBeDisabled();
    await fireEvent.press(searchButton);
    expect(api.requests()).toHaveLength(before);
  });

  it('keeps the heading and search reachable while products load', async () => {
    api.state.override = ({ route }) => (route === 'products' ? neverResolves() : undefined);
    await render(<ProductsRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Products' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search products or SKU')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: PRODUCT_ROW })).toBeNull();
    expect(screen.queryByText('No products yet')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces a failed read as an alert with a named retry, never as no products, and recovers', async () => {
    api.state.override = ({ route }) => (route === 'products' ? failure(500) : undefined);
    await render(<ProductsRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load products.');
    expect(screen.queryByText('No products yet')).toBeNull();

    api.state.override = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: PRODUCT_ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells an empty catalog from a search with no match', async () => {
    api.state.products = [];
    await render(<ProductsRoute />, { wrapper: SessionWrapper });
    expect(await screen.findByText('No products yet')).toBeOnTheScreen();
    expect(screen.getByText('Active catalog products will appear here.')).toBeOnTheScreen();

    api.state.products = createSyntheticApi().state.products;
    await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'zzz');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No matching products')).toBeOnTheScreen();
    expect(screen.getByText('Try a different product name or SKU.')).toBeOnTheScreen();
    expect(screen.queryByText('No products yet')).toBeNull();
  });

  it('opens a product with a heading, a named way back and read-only stock figures with their labels', async () => {
    await fireEvent.press(await renderProducts());

    expect(await screen.findByRole('header', { name: 'TEST-ONLY Linen shirt' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Back to products' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search variants or SKU')).toBeOnTheScreen();
    // The SKU belongs to the desktop row only; narrow layouts keep the compact row without it.
    expect(await screen.findByText('Blue / M')).toBeOnTheScreen();
    if (width >= 1024) expect(screen.getByText('SKU: LIN-BLU-M')).toBeOnTheScreen();
    else expect(screen.queryByText(/SKU: /)).toBeNull();
    for (const label of ['Available', 'On hand', 'Reserved']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    // Variant rows only display stock, so nothing offers to change it.
    expect(screen.queryByRole('button', { name: /adjust/i })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    expect(await screen.findByRole('header', { name: 'Products' })).toBeOnTheScreen();
  });

  it('announces a failed variant read and an empty variant list distinctly, with a retry that recovers', async () => {
    api.state.override = ({ route }) => (route === 'products/variants' ? failure(500) : undefined);
    await fireEvent.press(await renderProducts());

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
    api.state.override = undefined;
    api.state.variants = [];
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No active variants')).toBeOnTheScreen();
    expect(screen.getByText('Active product variants will appear here.')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Products route stale access removal', () => {
  beforeEach(() => Dimensions.set(buildWindow(390)));

  it('removes the catalog and an opened product the moment the products permission is revoked', async () => {
    await fireEvent.press(await renderProducts());
    expect(await screen.findByText('Blue / M')).toBeOnTheScreen();
    const requestsBefore = api.requests().length;

    await act(async () => controls.setWorkspaces(buildWorkspaces(['orders.read'])));

    expect(await screen.findByRole('alert')).toHaveTextContent(PRODUCTS_DENIED);
    expect(screen.queryByText(/TEST-ONLY Linen shirt/)).toBeNull();
    expect(screen.queryByText('Blue / M')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.requests()).toHaveLength(requestsBefore);
  });
});

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Inventory route accessibility, %s layout (%ipx)', (layout, width) => {
  const isWide = layout === 'wide';
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('names the list, search, filters, summary figures and every row, and marks nothing selected at first', async () => {
    await renderInventory();

    expect(screen.getByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Stock variants')).toBeOnTheScreen();
    expect(screen.getByLabelText('Search variants or SKU')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Refresh inventory' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'View all stock history' })).toBeOnTheScreen();

    // Summary tiles speak label and value together rather than as two separate texts.
    expect(screen.getByLabelText('Variants: 2')).toBeOnTheScreen();
    expect(screen.getByLabelText('Out of stock: 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Has reserved: 1')).toBeOnTheScreen();

    const tablist = screen.getByLabelText('Filter loaded variants');
    expect(tablist).toHaveProp('accessibilityRole', 'tablist');
    expect(
      within(tablist).getByRole('tab', { name: 'All loaded', selected: true })
    ).toBeOnTheScreen();
    expect(
      within(tablist).getByRole('tab', { name: 'Out of stock', selected: false })
    ).toBeOnTheScreen();
    expect(
      within(tablist).getByRole('tab', { name: 'Has reserved', selected: false })
    ).toBeOnTheScreen();

    // Each row's one spoken name carries the variant, its figures and its SKU, and reports whether it is selected.
    expect(screen.getByRole('button', { name: IN_STOCK_ROW, selected: false })).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: OUT_OF_STOCK_ROW, selected: false })
    ).toBeOnTheScreen();
    for (const button of screen.getAllByRole('button')) {
      expect(hasAccessibleName(button)).toBe(true);
    }

    // Wide shows a standing details region with its prompt; narrow has no region and no sheet until a row is chosen.
    if (isWide) {
      expect(screen.getByLabelText('Variant details')).toBeOnTheScreen();
      expect(screen.getByText('Select a variant to see its stock details.')).toBeOnTheScreen();
    } else {
      expect(screen.queryByLabelText('Variant details')).toBeNull();
      expect(screen.queryByLabelText('Variant stock details')).toBeNull();
    }
  });

  it('moves the selected state to the chosen row and shows its details in the layout-appropriate surface', async () => {
    await fireEvent.press(await renderInventory());

    expect(screen.getByRole('button', { name: IN_STOCK_ROW, selected: true })).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: OUT_OF_STOCK_ROW, selected: false })
    ).toBeOnTheScreen();
    expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
    // Figures are spoken as one labelled value each.
    for (const figure of ['On hand: 9', 'Reserved: 4', 'Available: 5']) {
      expect(screen.getByLabelText(figure)).toBeOnTheScreen();
    }
    expect(screen.getByRole('button', { name: 'View history' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();

    if (isWide) {
      expect(
        within(screen.getByLabelText('Variant details')).getByLabelText(
          'Selected variant stock details'
        )
      ).toBeOnTheScreen();
      expect(screen.queryByLabelText('Variant stock details')).toBeNull();
    } else {
      const sheet = screen.getByLabelText('Variant stock details');
      expect(sheet).toHaveProp('accessibilityViewIsModal', true);
      expect(screen.getByRole('header', { name: 'Variant stock details' })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Close' })).toBeOnTheScreen();
      expect(within(sheet).getByLabelText('Selected variant stock details')).toBeOnTheScreen();

      // The native back request closes the sheet and the selection together.
      await act(async () => (modalPropsAround(sheet).onRequestClose as () => void)());
      expect(screen.queryByLabelText('Variant stock details')).toBeNull();
      expect(screen.getByRole('button', { name: IN_STOCK_ROW, selected: false })).toBeOnTheScreen();

      // The labelled Close control does the same.
      await fireEvent.press(screen.getByRole('button', { name: IN_STOCK_ROW }));
      await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByLabelText('Variant stock details')).toBeNull();
    }
  });

  it('filters by the chosen tab and says so in words when no loaded variant matches', async () => {
    await renderInventory();

    await fireEvent.press(screen.getByRole('tab', { name: 'Out of stock' }));
    expect(screen.getByRole('tab', { name: 'Out of stock', selected: true })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: IN_STOCK_ROW })).toBeNull();
    expect(screen.getByRole('button', { name: OUT_OF_STOCK_ROW })).toBeOnTheScreen();

    api.state.variants = [api.state.variants[0]!];
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh inventory' }));
    expect(await screen.findByText('No variants match this filter')).toBeOnTheScreen();
    expect(screen.getByText('Try a different filter.')).toBeOnTheScreen();
  });

  it('keeps the heading and controls reachable while stock loads, with no row, empty state or alert', async () => {
    api.state.override = ({ route }) =>
      route === 'products/variants' ? neverResolves() : undefined;
    await render(<InventoryRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search variants or SKU')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: IN_STOCK_ROW })).toBeNull();
    expect(screen.queryByText('No active variants')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces a failed read as an alert with a named retry, never as no variants, and recovers', async () => {
    api.state.override = ({ route }) => (route === 'products/variants' ? failure(500) : undefined);
    await render(<InventoryRoute />, { wrapper: SessionWrapper });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
    expect(screen.queryByText('No active variants')).toBeNull();

    api.state.override = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: IN_STOCK_ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells an empty workspace from a search with no match', async () => {
    api.state.variants = [];
    await render(<InventoryRoute />, { wrapper: SessionWrapper });
    expect(await screen.findByText('No active variants')).toBeOnTheScreen();
    expect(screen.getByText('Active product variants will appear here.')).toBeOnTheScreen();

    api.state.variants = createSyntheticApi().state.variants;
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'ZZZ');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No matching variants')).toBeOnTheScreen();
    expect(screen.getByText('Try a different name or SKU.')).toBeOnTheScreen();
  });

  describe('stock history', () => {
    /** Opens the all-variants history from the inventory route. */
    async function openHistory() {
      await renderInventory();
      await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
    }

    it('opens a titled history with a labelled list, refresh and a named way back', async () => {
      await openHistory();

      expect(await screen.findByRole('header', { name: 'Stock history' })).toBeOnTheScreen();
      expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
      expect(screen.getByLabelText('Stock movements')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Refresh history' })).toBeOnTheScreen();
      for (const button of screen.getAllByRole('button')) {
        expect(hasAccessibleName(button)).toBe(true);
      }

      await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
      expect(await screen.findByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
    });

    it('keeps the way back reachable while history loads', async () => {
      api.state.override = ({ route }) =>
        route === 'inventory/stock-movements' ? neverResolves() : undefined;
      await openHistory();

      expect(await screen.findByText('Loading stock history…')).toBeOnTheScreen();
      expect(screen.queryByRole('alert')).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
      expect(await screen.findByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
    });

    it('announces a failed history read as an alert with a named retry and recovers', async () => {
      api.state.override = ({ route }) =>
        route === 'inventory/stock-movements' ? failure(500) : undefined;
      await openHistory();

      expect(await screen.findByRole('alert')).toHaveTextContent('Could not load stock history.');
      expect(screen.queryByText('No recorded stock movements.')).toBeNull();

      api.state.override = undefined;
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says plainly when there are no movements', async () => {
      api.state.movements = [];
      await openHistory();

      expect(await screen.findByText('No recorded stock movements.')).toBeOnTheScreen();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('removes the history and its private rows when the inventory permission is revoked', async () => {
      await openHistory();
      expect(await screen.findByText('Order: ORD-000101')).toBeOnTheScreen();
      const requestsBefore = api.requests().length;

      await act(async () => controls.setWorkspaces(buildWorkspaces(['orders.read'])));

      expect(await screen.findByRole('alert')).toHaveTextContent(INVENTORY_DENIED);
      expect(screen.queryByText('Order: ORD-000101')).toBeNull();
      expect(screen.queryByRole('header', { name: 'Stock history' })).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
      expect(api.requests()).toHaveLength(requestsBefore);
    });
  });
});

describe('Inventory route stale access removal', () => {
  beforeEach(() => Dimensions.set(buildWindow(390)));

  it('removes the open variant sheet, the list and their private text when the permission is revoked', async () => {
    await fireEvent.press(await renderInventory());
    expect(await screen.findByLabelText('Variant stock details')).toBeOnTheScreen();
    const requestsBefore = api.requests().length;

    await act(async () => controls.setWorkspaces(buildWorkspaces(['orders.read'])));

    expect(await screen.findByRole('alert')).toHaveTextContent(INVENTORY_DENIED);
    expect(screen.queryByLabelText('Variant stock details')).toBeNull();
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    expect(screen.queryByText(/TEST-ONLY Linen shirt/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.requests()).toHaveLength(requestsBefore);
  });
});

describe('Inventory route keyboard on web', () => {
  let browser: ReturnType<typeof installFakeBrowser>;
  let originalOnline: PropertyDescriptor | undefined;
  beforeEach(() => {
    browser = installFakeBrowser();
    originalOnline = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
  });
  afterEach(async () => {
    // Unmount while the fake document still exists, so effect cleanups can release their locks and listeners.
    await act(async () => cleanup());
    browser.restore();
    if (originalOnline) Object.defineProperty(globalThis.navigator, 'onLine', originalOnline);
    else Reflect.deleteProperty(globalThis.navigator, 'onLine');
  });

  it('moves between filter tabs with the arrow, Home and End keys, rolling the tab stop along with the selection', async () => {
    Dimensions.set(buildWindow(1280));
    await renderInventory();
    const tablist = screen.getByLabelText('Filter loaded variants');
    const tabs = within(tablist);
    const all = tabs.getByRole('tab', { name: 'All loaded' });
    const outOfStock = tabs.getByRole('tab', { name: 'Out of stock' });
    const reserved = tabs.getByRole('tab', { name: 'Has reserved' });
    expect(all.props.tabIndex).toBe(0);
    expect(outOfStock.props.tabIndex).toBe(-1);

    const preventDefault = jest.fn();
    await fireEvent(all, 'keyDown', { nativeEvent: { key: 'ArrowRight' }, preventDefault });
    expect(outOfStock).toBeSelected();
    expect(outOfStock.props.tabIndex).toBe(0);
    expect(all.props.tabIndex).toBe(-1);
    expect(screen.queryByRole('button', { name: IN_STOCK_ROW })).toBeNull();
    expect(screen.getByRole('button', { name: OUT_OF_STOCK_ROW })).toBeOnTheScreen();

    await fireEvent(outOfStock, 'keyDown', { nativeEvent: { key: 'End' }, preventDefault });
    expect(reserved).toBeSelected();
    await fireEvent(reserved, 'keyDown', { nativeEvent: { key: 'ArrowRight' }, preventDefault });
    expect(all).toBeSelected();
    await fireEvent(all, 'keyDown', { nativeEvent: { key: 'ArrowLeft' }, preventDefault });
    expect(reserved).toBeSelected();
    await fireEvent(reserved, 'keyDown', { nativeEvent: { key: 'Home' }, preventDefault });
    expect(all).toBeSelected();
    expect(preventDefault).toHaveBeenCalledTimes(5);

    // A key that is not a tab key is left alone for the browser.
    const ignored = jest.fn();
    await fireEvent(all, 'keyDown', { nativeEvent: { key: 'a' }, preventDefault: ignored });
    expect(ignored).not.toHaveBeenCalled();
    expect(all).toBeSelected();
  });

  it('applies the typed search on the keyboard submit key, and ignores a submit of unsupported text', async () => {
    Dimensions.set(buildWindow(1280));
    await renderInventory();
    const search = screen.getByLabelText('Search variants or SKU');
    expect(search).toHaveProp('returnKeyType', 'search');

    await fireEvent.changeText(search, 'LIN-RED');
    await fireEvent(search, 'submitEditing');
    await waitFor(() =>
      expect(
        Object.fromEntries(api.requestsTo('products/variants').at(-1)!.url.searchParams)
      ).toMatchObject({
        q: 'LIN-RED',
      })
    );
    expect(await screen.findByRole('button', { name: OUT_OF_STOCK_ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: IN_STOCK_ROW })).toBeNull();

    const before = api.requests().length;
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'bad\0text');
    await fireEvent(screen.getByLabelText('Search variants or SKU'), 'submitEditing');
    expect(await screen.findByRole('alert')).toHaveTextContent('Remove unsupported characters.');
    expect(api.requests()).toHaveLength(before);
  });

  it('presents the narrow details sheet as a modal dialog on web, locks page scroll while open and releases it on close', async () => {
    Dimensions.set(buildWindow(390));
    await fireEvent.press(await renderInventory());

    const sheet = await screen.findByLabelText('Variant stock details');
    expect(sheet).toHaveProp('role', 'dialog');
    expect(sheet).toHaveProp('aria-modal', true);
    expect(browser.bodyOverflow()).toBe('hidden');

    await act(async () => (modalPropsAround(sheet).onRequestClose as () => void)());
    expect(screen.queryByLabelText('Variant stock details')).toBeNull();
    expect(browser.bodyOverflow()).toBe('');
  });
});
