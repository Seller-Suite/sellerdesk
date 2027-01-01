import type { BusinessSettings } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';

import BusinessSettingsRoute from '@/app/(workspace)/business-settings';

import { installFakeBrowser } from '../utils/fakeBrowser';

const mockGet = jest.fn();
const mockUpdate = jest.fn();
const mockCapabilities = jest.fn();
let mockWorkspace: { id: string; permissions: string[] } | undefined;
let mockSelectionReady = true;
let mockUserId: string | undefined = 'test-user';
let mockSessionId = 'session-1';
let mockSessionPending = false;
let mockSessionRefetching = false;
let mockSessionOwnerId: string | undefined;
let mockSessionError: unknown = null;
const mockClient = {};
const mockMemberId = '8dbbc3a4-939c-4043-874e-15ef064131e0';
let mockQueryClient: QueryClient | undefined;

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: mockUserId
        ? {
            user: { id: mockUserId },
            session: { id: mockSessionId, userId: mockSessionOwnerId ?? mockUserId },
          }
        : undefined,
      isPending: mockSessionPending,
      isRefetching: mockSessionRefetching,
      error: mockSessionError,
    }),
  },
}));
jest.mock('@repo/api-client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    fields?: Record<string, unknown>;
    constructor(
      status: number,
      code: string,
      message: string,
      details: { fields?: Record<string, unknown> } = {}
    ) {
      super(message);
      this.status = status;
      this.code = code;
      this.fields = details.fields;
    }
  }
  return {
    ApiError,
    useApiClient: () => mockClient,
    getBusinessSettings: async (...args: unknown[]) => ({
      settings: await mockGet(...args),
      actorMemberId: mockMemberId,
    }),
    updateBusinessSettings: (...args: unknown[]) => mockUpdate(...args),
    getWorkspaceWriteCapabilities: (...args: unknown[]) => mockCapabilities(...args),
  };
});

// eslint-disable-next-line import/first
import { ApiError } from '@repo/api-client';

// These pre-existing form/write tests exercise their explicitly synthetic route opening.
// The real native root, selection, navigation and connection proof is covered separately.
jest.mock('@/inbox/received/actionOpening', () => {
  const opening = { isCurrent: () => true, signal: new AbortController().signal };
  return { useInboxActionOpening: () => ({ opening, localOpening: opening }) };
});

const VERSION = '2026-12-30T10:15:30.123Z';
const NEXT_VERSION = '2026-12-30T10:16:00.000Z';
const settings: BusinessSettings = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'TEST-ONLY Business',
  timezone: 'Asia/Kolkata',
  category: 'Fashion',
  country: 'IN',
  currency: 'INR',
  description: null,
  websiteUrl: null,
  taxId: null,
  companyEmail: 'owner@example.test',
  version: VERSION,
  lockedFields: ['country', 'currency'],
  readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: true },
};

/** Real React Query with a synthetic transport; no retries so failures show at once. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
  );
  useEffect(() => {
    mockQueryClient = client;
    return () => client.clear();
  }, [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Finds a field by its visible label; a required field's label carries a trailing asterisk. */
function field(label: string) {
  return screen.getByLabelText(new RegExp(`^${label}`));
}

/**
 * Types into a field. The first edit asks for the current-member proof, so this waits for that check to finish
 * before the test presses Save; an edit that changes nothing asks for nothing.
 */
async function edit(input: ReturnType<typeof field>, text: string) {
  await fireEvent.changeText(input, text);
  await waitFor(() =>
    expect(screen.queryByText('Checking that you can edit these settings…')).toBeNull()
  );
}

/** Renders the real route and waits for the form. */
async function openForm() {
  await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
  return screen.findByLabelText(/^Business name/);
}

let browser: ReturnType<typeof installFakeBrowser>;
const originalWindow = (globalThis as { window?: unknown }).window;
afterEach(() => {
  browser.restore();
  (globalThis as { window?: unknown }).window = originalWindow;
});

beforeEach(() => {
  jest.clearAllMocks();
  // Editing is offered on web only: nothing here proves a device's connectivity.
  browser = installFakeBrowser();
  // The unsaved-changes guard listens for the browser's beforeunload event while edits are unsaved.
  (globalThis as { window?: unknown }).window = {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
  mockSelectionReady = true;
  mockUserId = 'test-user';
  mockSessionId = 'session-1';
  mockSessionPending = false;
  mockSessionRefetching = false;
  mockSessionOwnerId = undefined;
  mockSessionError = null;
  mockWorkspace = { id: 'workspace-test-1', permissions: ['workspace.settings'] };
  mockGet.mockResolvedValue(settings);
  // The synthetic server's current-member proof for the selected workspace.
  mockCapabilities.mockImplementation(async () => ({
    workspaceId: mockWorkspace?.id,
    memberId: mockMemberId,
    currency: 'INR',
    permissions: mockWorkspace?.permissions ?? [],
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  }));
  mockUpdate.mockResolvedValue({ ...settings, name: 'Renamed', version: NEXT_VERSION });
});

describe('access and loading states', () => {
  it('waits while the session or workspace selection is not ready, without calling the API', async () => {
    mockSelectionReady = false;
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading business settings…')).toBeOnTheScreen();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('shows a denial and never calls the API without the workspace.settings permission', async () => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(screen.getByRole('alert')).toHaveTextContent(/You do not have access/);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('shows the server denial and no retry when the API answers 403', async () => {
    mockGet.mockRejectedValue(new ApiError(403, 'forbidden', 'No.'));
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(await screen.findByText(/do not have access/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers a retry after a failed load and then shows the form', async () => {
    mockGet.mockRejectedValueOnce(new TypeError('network'));
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('Could not load the business settings.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText(/^Business name/)).toBeOnTheScreen();
  });

  it('scopes the read to the selected workspace', async () => {
    await openForm();
    expect(mockGet.mock.calls[0]?.[1]).toBe('workspace-test-1');
  });
});

/** Lets a pending request be resolved or rejected by the test, at the moment it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Lists the business-settings entries still in the query cache. */
function cachedSettings() {
  return (
    mockQueryClient
      ?.getQueryCache()
      .findAll({ queryKey: ['business-settings'] })
      .filter((query) => query.state.data !== undefined) ?? []
  );
}

describe('authorization scope and retired data', () => {
  it('hides the form and fetches nothing while the session is still settling', async () => {
    mockSessionPending = true;
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading business settings…')).toBeOnTheScreen();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('hides private data and drops the cache while the session refetches, then reads again', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    expect(cachedSettings()).toHaveLength(1);

    mockSessionPending = true;
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(cachedSettings()).toHaveLength(0);

    mockSessionPending = false;
    await view.rerender(<BusinessSettingsRoute />);
    expect(await screen.findByLabelText(/^Business name/)).toBeOnTheScreen();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('hides everything when the session reports an error', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    mockSessionError = new Error('session lookup failed');
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(cachedSettings()).toHaveLength(0);
  });

  it('closes the form and clears the cache when the permission is revoked', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/);
    expect(cachedSettings()).toHaveLength(0);
  });

  it.each([
    ['session', () => (mockSessionId = 'session-2')],
    ['user', () => (mockUserId = 'other-user')],
    [
      'workspace',
      () => (mockWorkspace = { id: 'workspace-test-2', permissions: ['workspace.settings'] }),
    ],
  ])(
    'starts a new scope and discards the old draft when the %s changes',
    async (_label, change) => {
      const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
      await edit(await screen.findByLabelText(/^Business name/), 'Old Scope Draft');
      change();
      mockGet.mockResolvedValue({ ...settings, name: 'New Scope Business' });
      await view.rerender(<BusinessSettingsRoute />);
      await waitFor(() => expect(field('Business name').props.value).toBe('New Scope Business'));
      expect(screen.queryByDisplayValue('Old Scope Draft')).toBeNull();
      expect(mockGet).toHaveBeenCalledTimes(2);
    }
  );

  it('closes the settings for good when the read is refused, and sends nothing more', async () => {
    mockGet.mockRejectedValue(new ApiError(404, 'workspace_not_found', 'Gone.'));
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('closes the settings and keeps no draft when a save is refused', async () => {
    mockUpdate.mockRejectedValue(new ApiError(403, 'forbidden', 'No.'));
    await openForm();
    await edit(field('Business name'), 'Refused Draft');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/);
    expect(screen.queryByDisplayValue('Refused Draft')).toBeNull();
    expect(cachedSettings()).toHaveLength(0);
  });

  it('ignores a late save success after the session changed, and shows only the new scope', async () => {
    const late = deferred<BusinessSettings>();
    mockUpdate.mockReturnValue(late.promise);
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await edit(await screen.findByLabelText(/^Business name/), 'Late Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));

    mockSessionId = 'session-2';
    mockGet.mockResolvedValue({ ...settings, name: 'Second Session Business' });
    await view.rerender(<BusinessSettingsRoute />);
    await waitFor(() => expect(field('Business name').props.value).toBe('Second Session Business'));

    late.resolve({ ...settings, name: 'Late Name', version: NEXT_VERSION });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(field('Business name').props.value).toBe('Second Session Business');
    expect(screen.queryByText('Business settings saved.')).toBeNull();
    expect(
      cachedSettings().every(
        (query) =>
          (query.state.data as { settings: BusinessSettings } | undefined)?.settings.name !==
          'Late Name'
      )
    ).toBe(true);
  });

  it('hides the form while the session is refetching, then reads again', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    mockSessionRefetching = true;
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(cachedSettings()).toHaveLength(0);
    mockSessionRefetching = false;
    await view.rerender(<BusinessSettingsRoute />);
    expect(await screen.findByLabelText(/^Business name/)).toBeOnTheScreen();
  });

  it('fails closed, reading nothing, when the session does not belong to the user', async () => {
    mockSessionOwnerId = 'someone-else';
    await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading business settings…')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('hides a form that was showing when the session stops matching the user', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    mockSessionOwnerId = 'someone-else';
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(cachedSettings()).toHaveLength(0);
  });

  it('ignores a retained retry answer that arrives after the scope changed', async () => {
    mockGet.mockRejectedValueOnce(new TypeError('network'));
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByText('Could not load the business settings.');
    const late = deferred<BusinessSettings>();
    mockGet.mockReturnValueOnce(late.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));

    mockSessionId = 'session-2';
    mockGet.mockResolvedValue({ ...settings, name: 'Second Session Business' });
    await view.rerender(<BusinessSettingsRoute />);
    await waitFor(() => expect(field('Business name').props.value).toBe('Second Session Business'));

    late.resolve({ ...settings, name: 'Retired Answer' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(field('Business name').props.value).toBe('Second Session Business');
    expect(screen.queryByDisplayValue('Retired Answer')).toBeNull();
    expect(
      cachedSettings().every(
        (query) =>
          (query.state.data as { settings: BusinessSettings } | undefined)?.settings.name !==
          'Retired Answer'
      )
    ).toBe(true);
  });

  it('ignores a retained reload answer that arrives after the scope changed', async () => {
    mockUpdate.mockRejectedValue(new ApiError(409, 'settings_version_conflict', 'Changed.'));
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await edit(await screen.findByLabelText(/^Business name/), 'Draft');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('These settings changed somewhere else.');

    const late = deferred<BusinessSettings>();
    mockGet.mockReturnValueOnce(late.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));

    mockSessionId = 'session-2';
    mockGet.mockResolvedValue({ ...settings, name: 'Second Session Business' });
    await view.rerender(<BusinessSettingsRoute />);
    await waitFor(() => expect(field('Business name').props.value).toBe('Second Session Business'));
    late.resolve({ ...settings, name: 'Retired Reload', version: NEXT_VERSION });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(field('Business name').props.value).toBe('Second Session Business');
    expect(screen.queryByText('These settings changed somewhere else.')).toBeNull();
  });

  it('sends one request when Save is pressed twice before the screen re-renders', async () => {
    const pending = deferred<BusinessSettings>();
    mockUpdate.mockReturnValue(pending.promise);
    await openForm();
    await edit(field('Business name'), 'Double Press');
    const save = screen.getByRole('button', { name: 'Save changes' });
    await act(async () => {
      fireEvent.press(save);
      fireEvent.press(save);
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    pending.resolve({ ...settings, name: 'Double Press', version: NEXT_VERSION });
    expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps Load latest disabled while a later save is still in flight', async () => {
    mockUpdate.mockRejectedValueOnce(new ApiError(409, 'settings_version_conflict', 'Changed.'));
    await openForm();
    await edit(field('Business name'), 'Draft');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('These settings changed somewhere else.');

    const pending = deferred<BusinessSettings>();
    mockUpdate.mockReturnValueOnce(pending.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Load latest settings' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    expect(mockGet).toHaveBeenCalledTimes(1);
    pending.reject(new ApiError(409, 'settings_version_conflict', 'Changed.'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Load latest settings' })).toBeEnabled()
    );
  });

  it('stores nothing from a save in the query cache', async () => {
    await openForm();
    await edit(field('Business name'), 'Renamed');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Business settings saved.');
    expect(
      cachedSettings().every(
        (query) =>
          (query.state.data as { settings: BusinessSettings } | undefined)?.settings.name !==
          'Renamed'
      )
    ).toBe(true);
  });

  it('locks the fields and sends one request while a save is pending', async () => {
    const pending = deferred<BusinessSettings>();
    mockUpdate.mockReturnValue(pending.promise);
    await openForm();
    await edit(field('Business name'), 'Pending Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));

    expect(field('Business name').props.editable).toBe(false);
    await edit(field('Business name'), 'Typed During Save');
    expect(field('Business name').props.value).toBe('Pending Name');
    await fireEvent.press(screen.getByRole('button', { name: /Saving/ }));
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    pending.resolve({ ...settings, name: 'Pending Name', version: NEXT_VERSION });
    expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
    expect(field('Business name').props.editable).toBe(true);
  });

  it('leaves no settings in the cache after the screen closes', async () => {
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    await view.unmount();
    expect(cachedSettings()).toHaveLength(0);
  });
});

describe('the form', () => {
  it('shows the stored values, read-only country and currency, and plain profile facts', async () => {
    const name = await openForm();
    expect(name.props.value).toBe('TEST-ONLY Business');
    expect(field('Country').props.value).toBe('India (IN)');
    expect(field('Currency').props.value).toContain('(INR)');
    expect(field('Country').props.editable).toBe(false);
    expect(screen.getByText(/No tax ID is saved/)).toBeOnTheScreen();
    expect(screen.getByText('A company email is saved.')).toBeOnTheScreen();
    expect(screen.queryByText(/Orders cannot be created/)).toBeNull();
  });

  it('says plainly when orders cannot use the currency', async () => {
    mockGet.mockResolvedValue({
      ...settings,
      currency: 'USD',
      readiness: { ...settings.readiness, orderCurrencySupported: false },
    });
    await openForm();
    expect(screen.getByText(/Orders cannot be created in this currency yet/)).toBeOnTheScreen();
  });

  it('keeps Save and Discard disabled until something changes', async () => {
    await openForm();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await edit(field('Business name'), 'Renamed');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await edit(field('Business name'), 'TEST-ONLY Business ');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('saves only the changed field with the loaded version, then shows the saved values', async () => {
    await openForm();
    await edit(field('Business name'), 'Renamed');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0]?.slice(1)).toEqual([
      'workspace-test-1',
      { expectedVersion: VERSION, expectedMemberId: mockMemberId, name: 'Renamed' },
    ]);
    await waitFor(() => expect(field('Business name').props.value).toBe('Renamed'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('uses the version it just saved for the next save', async () => {
    await openForm();
    await edit(field('Business name'), 'Renamed');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Business settings saved.');
    await edit(field('Timezone'), 'Asia/Dubai');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[2]).toEqual({
      expectedVersion: NEXT_VERSION,
      expectedMemberId: mockMemberId,
      timezone: 'Asia/Dubai',
    });
  });

  it('clears an optional field by sending null', async () => {
    await openForm();
    await edit(field('Company email'), '');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0]?.[2]).toEqual({
      expectedVersion: VERSION,
      expectedMemberId: mockMemberId,
      companyEmail: null,
    });
  });

  it('shows inline errors for invalid input and does not call the API', async () => {
    await openForm();
    await edit(field('Company email'), 'not-an-email');
    await edit(field('Business name'), '  ');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Check the highlighted fields.')).toBeOnTheScreen();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(1);
    expect(mockUpdate).not.toHaveBeenCalled();
    await edit(field('Business name'), 'Fixed');
    expect(screen.queryByText('Enter a business name.')).toBeNull();
  });

  it('puts server field messages on their fields and keeps the draft', async () => {
    mockUpdate.mockRejectedValue(
      new ApiError(422, 'validation_failed', 'Check.', {
        fields: { companyEmail: 'Server says no.' },
      })
    );
    await openForm();
    await edit(field('Company email'), 'a@b.test');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Server says no.')).toBeOnTheScreen();
    expect(field('Company email').props.value).toBe('a@b.test');
  });

  it('shows a plain error and allows another try after a definite refusal such as 400', async () => {
    mockUpdate.mockRejectedValueOnce(new ApiError(400, 'malformed_request', 'Bad.'));
    await openForm();
    await edit(field('Business name'), 'Draft Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(/Could not save\. Your changes are still here/)
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it.each([
    ['a network failure', () => new TypeError('network')],
    ['a server error', () => new ApiError(500, 'internal_error', 'Boom.')],
    ['a gateway timeout', () => new ApiError(504, 'service_unavailable', 'Timeout.')],
  ])(
    'pauses saving after %s, because the save may have gone through',
    async (_label, makeError) => {
      mockUpdate.mockRejectedValueOnce(makeError());
      await openForm();
      await edit(field('Business name'), 'Draft Name');
      await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
      expect(
        await screen.findByText('We could not confirm that the save went through.')
      ).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
      expect(field('Business name').props.value).toBe('Draft Name');
      await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
      expect(mockUpdate).toHaveBeenCalledTimes(1);
    }
  );

  it('reconciles an unknown outcome by loading what the server holds, without a second write', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    await openForm();
    await edit(field('Business name'), 'Applied Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');
    mockGet.mockResolvedValue({ ...settings, name: 'Applied Name', version: NEXT_VERSION });
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await waitFor(() => expect(field('Business name').props.value).toBe('Applied Name'));
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps saving paused after an unknown outcome until a reload succeeds, then saves from the fresh form', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    await openForm();
    await edit(field('Business name'), 'Applied Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');

    mockGet.mockRejectedValueOnce(new TypeError('network'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await screen.findByText('Could not load the business settings.');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    mockGet.mockResolvedValue({ ...settings, name: 'Applied Name', version: NEXT_VERSION });
    const proofReadsBeforeRetry = mockCapabilities.mock.calls.length;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(field('Business name').props.value).toBe('Applied Name'));
    // A plain read carries no fresh proof of this member, so it never lifts the pause.
    expect(screen.getByText('We could not confirm that the save went through.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockCapabilities).toHaveBeenCalledTimes(proofReadsBeforeRetry);

    // Only a reload backed by a fresh proof lifts it.
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await waitFor(() =>
      expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull()
    );
    expect(mockCapabilities.mock.calls.length).toBeGreaterThan(proofReadsBeforeRetry);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();

    await edit(field('Business name'), 'Next Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[2]).toEqual({
      expectedVersion: NEXT_VERSION,
      expectedMemberId: mockMemberId,
      name: 'Next Name',
    });
  });

  it('keeps an unknown outcome across a same-visit remount until the latest settings are loaded', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    await edit(field('Business name'), 'Applied Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');

    // The session settles again inside the same visit: the form is replaced by a new one.
    mockSessionRefetching = true;
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    mockSessionRefetching = false;
    await view.rerender(<BusinessSettingsRoute />);
    await screen.findByLabelText(/^Business name/);

    // The new form does not unlock writes: it still asks for the latest settings first.
    expect(screen.getByText('We could not confirm that the save went through.')).toBeOnTheScreen();
    await edit(field('Business name'), 'Another Name');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    mockGet.mockResolvedValue({ ...settings, name: 'Applied Name', version: NEXT_VERSION });
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await waitFor(() => expect(field('Business name').props.value).toBe('Applied Name'));
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();

    await edit(field('Business name'), 'Another Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[2]).toEqual({
      expectedVersion: NEXT_VERSION,
      expectedMemberId: mockMemberId,
      name: 'Another Name',
    });
  });

  it('keeps an unknown outcome across an unsettled transient workspace selection', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    await edit(field('Business name'), 'Draft name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('We could not confirm that the save went through.')
    ).toBeOnTheScreen();
    const original = mockWorkspace;
    mockSelectionReady = false;
    mockWorkspace = { id: 'unsettled-workspace', permissions: ['workspace.settings'] };
    await view.rerender(<BusinessSettingsRoute />);
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    mockWorkspace = original;
    mockSelectionReady = true;
    await view.rerender(<BusinessSettingsRoute />);
    expect(
      await screen.findByText('We could not confirm that the save went through.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('treats a save still in flight when its form is replaced as unknown, and reloads only once it has settled', async () => {
    const late = deferred<typeof settings>();
    mockUpdate.mockReturnValue(late.promise);
    const view = await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
    await screen.findByLabelText(/^Business name/);
    await edit(field('Business name'), 'Applied Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));

    mockSessionRefetching = true;
    await view.rerender(<BusinessSettingsRoute />);
    mockSessionRefetching = false;
    await view.rerender(<BusinessSettingsRoute />);
    await screen.findByText('We could not confirm that the save went through.');
    expect(screen.getByRole('button', { name: 'Load latest settings' })).toBeDisabled();
    await edit(field('Business name'), 'Another Name');
    expect(field('Business name').props.value).toBe(settings.name);
    expect(mockGet).toHaveBeenCalledTimes(2);

    // Even a definite success from the replaced form does not unlock writes by itself.
    await act(async () => {
      late.resolve({ ...settings, name: 'Applied Name', version: NEXT_VERSION });
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Load latest settings' })).toBeEnabled()
    );
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('offers the recovery button beside the alert, not inside it, so a screen reader can reach it', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    await openForm();
    await edit(field('Business name'), 'Applied Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');

    const alert = screen.getByRole('alert');
    const recovery = screen.getByRole('button', { name: 'Load latest settings' });
    expect(recovery).toBeOnTheScreen();
    for (let ancestor = recovery.parent; ancestor; ancestor = ancestor.parent) {
      expect(ancestor).not.toBe(alert);
      expect(ancestor.props.accessible).not.toBe(true);
    }
  });

  it('on a stale version keeps the draft, then loads the latest only when the seller asks', async () => {
    mockUpdate.mockRejectedValue(
      new ApiError(409, 'settings_version_conflict', 'Changed elsewhere.')
    );
    await openForm();
    await edit(field('Business name'), 'My Draft');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('These settings changed somewhere else.')).toBeOnTheScreen();
    expect(field('Business name').props.value).toBe('My Draft');

    mockGet.mockResolvedValue({ ...settings, name: 'Changed Elsewhere', version: NEXT_VERSION });
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    await waitFor(() => expect(field('Business name').props.value).toBe('Changed Elsewhere'));
    expect(screen.queryByText('These settings changed somewhere else.')).toBeNull();
  });

  it('asks before discarding and restores the saved values only when confirmed', async () => {
    await openForm();
    await edit(field('Business name'), 'Draft Name');
    await fireEvent.press(screen.getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Discard your changes?')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Keep editing' }));
    expect(field('Business name').props.value).toBe('Draft Name');

    await fireEvent.press(screen.getByRole('button', { name: 'Discard changes' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(field('Business name').props.value).toBe('TEST-ONLY Business'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('never sends country or currency', async () => {
    await openForm();
    await edit(field('Business name'), 'Renamed');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(JSON.stringify(mockUpdate.mock.calls[0]?.[2])).not.toMatch(/country|currency/);
  });
});
