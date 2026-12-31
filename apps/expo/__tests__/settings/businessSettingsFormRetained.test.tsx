import type { BusinessSettings } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';

import { BusinessSettingsForm } from '@/settings/businessSettingsForm';
import { createSaveGate } from '@/settings/hooks';

const mockUpdate = jest.fn();
const mockClient = {};
/** Every "Save changes" onPress the form handed to its button, oldest first, so a test can call a retained one. */
const mockSaveHandlers: (() => void)[] = [];
let mockCurrent = true;
let mockGate = createSaveGate();
/** How many more "still current" answers the scope gives before it reports a change. */
let mockCurrentBudget = Infinity;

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

/** Mounts the form with a controllable "still current" proof. */
async function openForm() {
  await render(
    <BusinessSettingsForm
      isCurrent={() => mockCurrent && mockCurrentBudget-- > 0}
      onReload={jest.fn()}
      saveGate={mockGate}
      settings={settings}
      visit={visit}
      workspaceId="workspace-test-1"
    />,
    { wrapper: Wrapper }
  );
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
    expect(mockUpdate.mock.calls[0]?.[2]).toEqual({ expectedVersion: VERSION, name: 'Draft B' });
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
    // The press-time check passes; the check made inside the mutation, right before sending, does not.
    mockCurrentBudget = 1;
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
});
