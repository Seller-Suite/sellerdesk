import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';
import { customerScopeKey } from '@/customers/utils';

import { TEST_DETAIL, TEST_LIST_PAGE, TEST_SCOPE } from '../utils/customerFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);

// One stable client, as the real hook returns; a fresh object per render would retire the visit on every re-render.
const mockApiClient = { synthetic: 1 };
const mockList = jest.fn();
const mockDetail = jest.fn();
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: 'workspace-test-1', permissions: ['inbox.read'] },
    isSelectionReady: true,
  }),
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
const SEARCH_LABEL = 'Search customers';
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

/** Sets the synthetic window size, which is the only layout input the directory reads. */
async function setWindowWidth(width: number) {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

/** Pretends to be the web platform and records the label (or test id) of every element that takes focus. */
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

/** Mounts the real Customers route. */
async function renderRoute() {
  return render(<CustomersRoute />, { wrapper: Wrapper });
}

/** Types a term and submits it the way a keyboard search action does. */
async function submitFromKeyboard(term: string) {
  const input = screen.getByLabelText(SEARCH_LABEL);
  await fireEvent.changeText(input, term);
  await fireEvent(input, 'submitEditing', { nativeEvent: { text: term } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockReset();
  mockDetail.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockList.mockResolvedValue(TEST_LIST_PAGE);
  mockDetail.mockResolvedValue(TEST_DETAIL);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await setWindowWidth(750);
});

describe.each([320, 390])('narrow mounted route at %i wide', (width) => {
  beforeEach(() => setWindowWidth(width));

  it('shows one pane at a time and keeps the submitted search term across a profile visit', async () => {
    await renderRoute();
    await screen.findByRole('button', FIRST_ROW);
    await submitFromKeyboard('Asha');
    await screen.findByRole('button', FIRST_ROW);
    expect(mockList).toHaveBeenLastCalledWith(
      expect.anything(),
      'workspace-test-1',
      { search: 'Asha' },
      expect.anything()
    );

    await fireEvent.press(screen.getByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    expect(screen.queryByLabelText(SEARCH_LABEL)).toBeNull();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    const input = await screen.findByLabelText(SEARCH_LABEL);
    expect(input.props.value).toBe('Asha');
    expect(screen.getByRole('button', FIRST_ROW)).toBeTruthy();
  });

  it('keeps an unsubmitted draft when the profile is opened and closed', async () => {
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await fireEvent.changeText(await screen.findByLabelText(SEARCH_LABEL), 'Rav');
    await fireEvent.press(screen.getByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect((await screen.findByLabelText(SEARCH_LABEL)).props.value).toBe('Rav');
  });

  it('announces the profile and the list on native when the pane changes', async () => {
    const announce = jest
      .spyOn(ReactNative.AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    expect(announce).toHaveBeenCalledWith('Customer profile');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await screen.findByRole('button', FIRST_ROW);
    expect(announce).toHaveBeenLastCalledWith('Customers');
  });

  it('moves web focus to the profile and back to the row that was opened', async () => {
    const focused = trackWebFocus();
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    expect(focused).toEqual(['Back to customers']);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await screen.findByRole('button', FIRST_ROW);
    expect(focused).toEqual(['Back to customers', FIRST_ROW.name]);
  });

  it('falls back to the page heading when the opened customer is no longer in the list', async () => {
    const focused = trackWebFocus();
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    await act(async () => {
      client.setQueryData(
        [...customerScopeKey({ ...TEST_SCOPE, workspaceId: 'workspace-test-1' }), 'list', null],
        { pages: [{ items: [TEST_LIST_PAGE.items[1]], nextCursor: null }], pageParams: [undefined] }
      );
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await screen.findByRole('button', { name: 'View TEST-ONLY Ravi Buyer' });
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(focused).toEqual(['Back to customers', 'customerListHeading']);
  });

  it('exposes loading as a polite progress status, not plain text', async () => {
    mockList.mockReturnValue(new Promise(() => undefined));
    await renderRoute();
    const progress = await screen.findByRole('progressbar', { name: 'Loading customers…' });
    expect(progress.props.accessibilityLiveRegion).toBe('polite');
  });

  it('exposes the profile loading state as a polite progress status', async () => {
    mockDetail.mockReturnValue(new Promise(() => undefined));
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    const progress = await screen.findByRole('progressbar', { name: 'Loading customer…' });
    expect(progress.props.accessibilityLiveRegion).toBe('polite');
  });
});

describe('wide mounted route at 1280 wide', () => {
  beforeEach(() => setWindowWidth(1280));

  it('keeps list, search and profile together and does not steal focus on open', async () => {
    const announce = jest
      .spyOn(ReactNative.AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await renderRoute();
    await submitFromKeyboard('Asha');
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    expect(screen.getByLabelText(SEARCH_LABEL).props.value).toBe('Asha');
    expect(screen.getByRole('button', FIRST_ROW)).toBeTruthy();
    expect(announce).not.toHaveBeenCalledWith('Customer profile');
  });

  it('returns to the opened row after closing the profile', async () => {
    const focused = trackWebFocus();
    await renderRoute();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
    expect(focused).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(focused).toEqual([FIRST_ROW.name]);
    expect(screen.queryByRole('header', { name: 'TEST-ONLY Asha Buyer' })).toBeNull();
  });
});
