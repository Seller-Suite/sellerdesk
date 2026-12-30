import type { BusinessSettings } from '@repo/contracts';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { StaleSaveError, useUpdateBusinessSettings } from '@/settings/hooks';

const mockUpdate = jest.fn();
let mockClient: object = { id: 'client-a' };

jest.mock('@repo/api-client', () => ({
  useApiClient: () => mockClient,
  getBusinessSettings: jest.fn(),
  updateBusinessSettings: (...args: unknown[]) => mockUpdate(...args),
}));

const saved = { name: 'Saved', version: '2026-12-30T10:16:00.000Z' } as BusinessSettings;
const request = { expectedVersion: '2026-12-30T10:15:30.123Z', name: 'Saved' };
const visit = { refused: false, refuse: jest.fn(), isCurrent: () => true };

/** A real query client around the hook; a failed mutation must not retry. */
function createWrapper() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

/** Lets queued microtasks and timers run. */
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockClient = { id: 'client-a' };
  visit.refused = false;
  onlineManager.setOnline(true);
  mockUpdate.mockResolvedValue(saved);
});

afterEach(() => {
  onlineManager.setOnline(true);
});

describe('useUpdateBusinessSettings dispatch guard', () => {
  it('sends a current request once, with the client and workspace it was asked with', async () => {
    const { result } = await renderHook(() => useUpdateBusinessSettings('workspace-1', visit), {
      wrapper: createWrapper(),
    });
    let answer: BusinessSettings | undefined;
    await act(async () => {
      answer = await result.current.save({ request, canDispatch: () => true });
    });
    expect(answer).toBe(saved);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(mockClient, 'workspace-1', request);
  });

  it('does not send a request retired in the queued microtask before the mutation runs', async () => {
    const { result } = await renderHook(() => useUpdateBusinessSettings('workspace-1', visit), {
      wrapper: createWrapper(),
    });
    let live = true;
    let outcome: unknown;
    await act(async () => {
      const pending = result.current.save({ request, canDispatch: () => live });
      live = false;
      outcome = await pending.catch((error: unknown) => error);
    });
    expect(outcome).toBeInstanceOf(StaleSaveError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not send when the visit was refused before the request left', async () => {
    const { result } = await renderHook(() => useUpdateBusinessSettings('workspace-1', visit), {
      wrapper: createWrapper(),
    });
    let outcome: unknown;
    await act(async () => {
      const pending = result.current.save({ request, canDispatch: () => true });
      visit.refused = true;
      outcome = await pending.catch((error: unknown) => error);
    });
    expect(outcome).toBeInstanceOf(StaleSaveError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not send when the API client changed after the save was asked for', async () => {
    const { result, rerender } = await renderHook(
      () => useUpdateBusinessSettings('workspace-1', visit),
      { wrapper: createWrapper() }
    );
    const retainedSave = result.current.save;
    mockClient = { id: 'client-b' };
    await rerender({});
    let outcome: unknown;
    await act(async () => {
      outcome = await retainedSave({ request, canDispatch: () => true }).catch(
        (error: unknown) => error
      );
    });
    expect(outcome).toBeInstanceOf(StaleSaveError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('is not paused while offline, so nothing is queued to replay under a later session', async () => {
    onlineManager.setOnline(false);
    mockUpdate.mockRejectedValue(new TypeError('network request failed'));
    const { result } = await renderHook(() => useUpdateBusinessSettings('workspace-1', visit), {
      wrapper: createWrapper(),
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current
        .save({ request, canDispatch: () => true })
        .catch((error: unknown) => error);
    });
    // It ran at once and failed as an ordinary unknown outcome rather than waiting for the network.
    expect(outcome).toBeInstanceOf(TypeError);
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    // The session changes, then the network returns: the old save is not replayed.
    visit.refused = true;
    mockClient = { id: 'client-b' };
    onlineManager.setOnline(true);
    await flush();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a save asked while offline whose scope changed before it could start', async () => {
    onlineManager.setOnline(false);
    const { result } = await renderHook(() => useUpdateBusinessSettings('workspace-1', visit), {
      wrapper: createWrapper(),
    });
    let live = true;
    let outcome: unknown;
    await act(async () => {
      const pending = result.current.save({ request, canDispatch: () => live });
      live = false;
      onlineManager.setOnline(true);
      outcome = await pending.catch((error: unknown) => error);
    });
    expect(outcome).toBeInstanceOf(StaleSaveError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
