import type { BusinessSettings, WorkspaceWriteCapabilities } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';

import { BusinessSettingsForm } from '@/settings/businessSettingsForm';
import { createSaveGate } from '@/settings/hooks';
import type { SettingsEditAccess } from '@/settings/types';

const mockUpdate = jest.fn();
const mockClient = {};
/** Every "Save changes" onPress the form handed to its button, oldest first, so a test can call a retained one. */
const mockSaveHandlers: (() => void)[] = [];
let mockCurrent = true;
let mockGate = createSaveGate();
/** How many more "still current" answers the scope gives before it reports a change. */
let mockCurrentBudget = Infinity;
const PROOF: WorkspaceWriteCapabilities = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
  currency: 'INR',
  permissions: ['workspace.settings'],
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: false,
};
/** The synthetic proof the form is given; a test makes it retire, refuse to refresh, or lose its state. */
let mockProofCurrent = true;
let mockRefresh: jest.Mock;
let mockAccessState: SettingsEditAccess['state'] = 'ready';

jest.mock('@repo/api-client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    fields?: Record<string, unknown>;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    useApiClient: () => mockClient,
    updateBusinessSettings: (...args: unknown[]) => mockUpdate(...args),
  };
});
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    /** Records the save handler of each render, then renders the real button. */
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.label === 'Save changes' && props.onPress) mockSaveHandlers.push(props.onPress);
      return <actual.Button {...props} />;
    },
  };
});

const VERSION = '2026-12-30T10:15:30.123Z';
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
  companyEmail: null,
  version: VERSION,
  lockedFields: ['country', 'currency'],
  readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: false },
};
const visit = { refused: false, refuse: jest.fn(), isCurrent: () => true };

/** Real React Query and theme around the form under test. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  );
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Builds the proof object the screen would hand the form, from the test's controls. */
function buildAccess(): SettingsEditAccess {
  return {
    state: mockAccessState,
    capability: mockAccessState === 'ready' ? PROOF : null,
    refresh: () => mockRefresh(),
    isCurrent: (proof) => proof === PROOF && mockProofCurrent,
  };
}

/** Re-reads the test's proof controls on every render, like the screen does. */
function Host() {
  return (
    <BusinessSettingsForm
      access={buildAccess()}
      isCurrent={() => mockCurrent && mockCurrentBudget-- > 0}
      onEditStart={jest.fn()}
      onReload={jest.fn().mockResolvedValue('reloaded')}
      saveGate={mockGate}
      settings={settings}
      visit={visit}
      workspaceId="workspace-test-1"
    />
  );
}

/** Mounts the form with a controllable "still current" proof. */
async function openForm() {
  await render(<Host />, { wrapper: Wrapper });
}

/** Finds an input by its visible label (a required field's label ends in an asterisk). */
function field(label: string) {
  return screen.getByLabelText(new RegExp(`^${label}`));
}

/** Calls a retained save handler the way a stale timer or event would, outside the screen's own press path. */
async function callRetained(handler: () => void) {
  await act(async () => {
    handler();
  });
}

const { ApiError } = jest.requireMock('@repo/api-client') as {
  ApiError: new (status: number, code: string, message: string) => Error;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSaveHandlers.length = 0;
  mockCurrent = true;
  mockCurrentBudget = Infinity;
  mockGate = createSaveGate();
  mockProofCurrent = true;
  mockAccessState = 'ready';
  mockRefresh = jest.fn(async () => PROOF);
});

describe('retained save callbacks', () => {
  it('refuses a pre-failure callback after an unknown outcome, even once the lock has opened', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    const preFailure = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    await callRetained(preFailure);
    await callRetained(mockSaveHandlers[mockSaveHandlers.length - 1]!);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps refusing every retained callback after the draft changes following an unknown outcome', async () => {
    mockUpdate.mockRejectedValueOnce(new ApiError(503, 'service_unavailable', 'Down.'));
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    const preFailure = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');
    const afterUnknown = mockSaveHandlers[mockSaveHandlers.length - 1]!;

    await fireEvent.changeText(field('Business name'), 'Draft B');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    for (const handler of [
      preFailure,
      afterUnknown,
      mockSaveHandlers[mockSaveHandlers.length - 1]!,
    ]) {
      await callRetained(handler);
    }
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('refuses a callback from an older draft even when nothing failed', async () => {
    mockUpdate.mockResolvedValue({
      ...settings,
      name: 'Draft B',
      version: '2026-12-30T10:16:00.000Z',
    });
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    const olderDraft = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    await fireEvent.changeText(field('Business name'), 'Draft B');

    await callRetained(olderDraft);
    expect(mockUpdate).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]?.[2]).toEqual({
      expectedVersion: VERSION,
      expectedMemberId: PROOF.memberId,
      name: 'Draft B',
    });
  });

  it('refuses a callback from before a successful save, which holds the old base version', async () => {
    mockUpdate.mockResolvedValue({
      ...settings,
      name: 'Saved',
      version: '2026-12-30T10:16:00.000Z',
    });
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Saved');
    const beforeSave = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Business settings saved.');

    await fireEvent.changeText(field('Business name'), 'Saved Again');
    await callRetained(beforeSave);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('refuses the latest callback too once the authenticated scope is no longer current', async () => {
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    mockCurrent = false;
    await callRetained(mockSaveHandlers[mockSaveHandlers.length - 1]!);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('sends nothing, and reports no unknown outcome, when the scope changes between the press and the request', async () => {
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    // The press-time check and the one after the proof read pass; the check made inside the mutation, right before sending, does not.
    mockCurrentBudget = 2;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();
  });

  it('still pauses on an unknown outcome and then refuses retained callbacks', async () => {
    mockUpdate.mockRejectedValueOnce(new TypeError('network'));
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    const preFailure = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('We could not confirm that the save went through.');
    await callRetained(preFailure);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the scope changes while the fresh proof is being read, and reports no unknown outcome', async () => {
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    mockCurrentBudget = 1;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();
  });
});

describe('the proof a save needs', () => {
  it('sends the reviewed draft only after a fresh proof, once, with the loaded version', async () => {
    mockUpdate.mockResolvedValue({
      ...settings,
      name: 'Draft A',
      version: '2026-12-30T10:16:00.000Z',
    });
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Business settings saved.');
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0]?.[2]).toEqual({
      expectedVersion: VERSION,
      expectedMemberId: PROOF.memberId,
      name: 'Draft A',
    });
  });

  it('sends nothing, keeps the draft and says so when no fresh proof can be had', async () => {
    mockRefresh = jest.fn(async () => null);
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Nothing was sent because your access/)).toBeOnTheScreen();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Draft A')).toBeOnTheScreen();
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('sends nothing when the proof retires between the proof read and the request', async () => {
    mockRefresh = jest.fn(async () => {
      mockProofCurrent = false;
      return PROOF;
    });
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(screen.queryByText('We could not confirm that the save went through.')).toBeNull();
    expect(screen.getByDisplayValue('Draft A')).toBeOnTheScreen();
  });

  it('shows nothing of a late answer whose proof retired after the request left, and pauses saving', async () => {
    mockUpdate.mockImplementation(async () => {
      mockProofCurrent = false;
      return {
        ...settings,
        name: 'Draft A',
        taxId: 'TEST-ONLY-TAX',
        version: '2026-12-30T10:16:00.000Z',
      };
    });
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('We could not confirm that the save went through.')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Business settings saved.')).toBeNull();
    expect(screen.queryByDisplayValue('TEST-ONLY-TAX')).toBeNull();
    expect(screen.queryByText(/A tax ID is saved/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('refuses a retained callback once the proof is not ready, and offers no save button action', async () => {
    await openForm();
    await fireEvent.changeText(field('Business name'), 'Draft A');
    const whileReady = mockSaveHandlers[mockSaveHandlers.length - 1]!;
    mockAccessState = 'unconfirmed';
    await screen.rerender(<Host />);
    await fireEvent.changeText(field('Business name'), 'Draft B');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(screen.getByText(/could not confirm that you can edit/)).toBeOnTheScreen();
    await callRetained(whileReady);
    await callRetained(mockSaveHandlers[mockSaveHandlers.length - 1]!);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('makes the form read-only, with a plain notice, where nothing proves the connection', async () => {
    mockAccessState = 'unsupported';
    await openForm();
    expect(screen.getByText(/not available on this device yet/)).toBeOnTheScreen();
    expect(field('Business name')).toHaveProp('editable', false);
    await fireEvent.changeText(field('Business name'), 'Draft A');
    expect(screen.queryByDisplayValue('Draft A')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
