import { ApiError } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import {
  notifyManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useOverviewReads } from '@/overview/hooks/useOverviewReads';
import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';

import {
  AGENT_PERMISSIONS,
  OVERVIEW_OTHER_WORKSPACE_ID,
  OVERVIEW_WORKSPACE_ID,
  OWNER_PERMISSIONS,
  buildCapabilities,
  buildHealth,
} from '../utils/overviewFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

let mockApiClient: object;
const mockCapabilities = jest.fn();
const mockReadiness = jest.fn();
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockApiClient,
  getWorkspaceWriteCapabilities: (...args: unknown[]) => mockCapabilities(...args),
  getReceiptHealth: (...args: unknown[]) => mockReadiness(...args),
}));

type ProbeProps = {
  scopeKey?: string;
  workspaceId?: string;
  permissions?: readonly Permission[];
  ready?: boolean;
  onDenied?: () => void;
};
type Snapshot = ReturnType<typeof useOverviewReads> & { refused: boolean };

let snapshots: Snapshot[];
let client: QueryClient;

/** Renders the hook and records the value of every render, so a test can prove what was never drawn. */
function Probe({
  scopeKey = 'scope-1',
  workspaceId = OVERVIEW_WORKSPACE_ID,
  permissions = OWNER_PERMISSIONS,
  ready = true,
  onDenied,
}: ProbeProps) {
  const visit = usePrivateReadVisit(onDenied);
  const reads = useOverviewReads({ scopeKey, workspaceId, permissions, ready, visit });
  snapshots.push({ ...reads, refused: visit.refused });
  return null;
}

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The newest recorded render. */
function latest(): Snapshot {
  return snapshots[snapshots.length - 1];
}

/** The retry of a read, taken from the newest render in which that read is in the failed state. */
function failedRetry(read: 'capabilities' | 'readiness'): () => void {
  const failed = [...snapshots].reverse().find(({ [read]: state }) => state.kind === 'error');
  const state = failed?.[read];
  if (state?.kind !== 'error') throw new Error(`No failed ${read} render was recorded.`);
  return state.retry;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities.mockReset();
  mockReadiness.mockReset();
  onlineManager.setOnline(true);
  snapshots = [];
  mockApiClient = { synthetic: 1 };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockCapabilities.mockResolvedValue(buildCapabilities());
  mockReadiness.mockResolvedValue(buildHealth());
});

afterEach(() => {
  onlineManager.setOnline(true);
  client.clear();
});

describe('what a render may carry', () => {
  it('carries data only once both reads settled, and never while pending', async () => {
    await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().capabilities.kind).toBe('data'));
    expect(snapshots[0].capabilities.kind).toBe('loading');
    expect(snapshots[0].readiness.kind).toBe('loading');
    await waitFor(() => expect(latest().readiness.kind).toBe('data'));
  });

  it('suppresses mismatched permissions in the very render the answer arrives and latches before anything is drawn', async () => {
    const denied = jest.fn();
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ permissions: [...AGENT_PERMISSIONS], canCreateProduct: false })
    );
    await render(<Probe onDenied={denied} />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().refused).toBe(true));
    expect(snapshots.some(({ capabilities }) => capabilities.kind === 'data')).toBe(false);
    expect(snapshots.filter(({ accessChanged }) => accessChanged).length).toBeGreaterThan(0);
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'capabilities',
      () =>
        mockCapabilities.mockResolvedValue(
          buildCapabilities({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID })
        ),
    ],
    [
      'readiness',
      () =>
        mockReadiness.mockResolvedValue(buildHealth({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID })),
    ],
  ])('never carries a %s answer that names another business', async (read, arrange) => {
    arrange();
    await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().refused).toBe(true));
    expect(
      snapshots.some((snapshot) => snapshot.accessChanged && snapshot.capabilities.kind === 'data')
    ).toBe(false);
    expect(
      snapshots.some((snapshot) => snapshot.accessChanged && snapshot.readiness.kind === 'data')
    ).toBe(false);
    expect(read).toBeTruthy();
  });

  it('accepts a workspace id that differs only in letter case', async () => {
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ workspaceId: OVERVIEW_WORKSPACE_ID.toUpperCase() })
    );
    await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().capabilities.kind).toBe('data'));
    expect(latest().accessChanged).toBe(false);
  });

  it('turns to offline and purges when the network drops, and carries no data while offline', async () => {
    await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().readiness.kind).toBe('data'));
    await act(async () => onlineManager.setOnline(false));
    expect(latest().capabilities.kind).toBe('offline');
    expect(latest().readiness.kind).toBe('offline');
  });
});

describe('a retained retry', () => {
  /** Renders with the capabilities read failing once, so a retry exists, and returns it. */
  async function withFailedRetry(props: ProbeProps = {}) {
    mockCapabilities.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    const view = await render(<Probe {...props} />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().capabilities.kind).toBe('error'));
    await waitFor(() => expect(latest().readiness.kind).toBe('data'));
    const retry = failedRetry('capabilities');
    mockCapabilities.mockClear();
    return { view, retry };
  }

  it('dispatches exactly once while it is the current failed read', async () => {
    const { retry } = await withFailedRetry();
    await act(async () => retry());
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(latest().capabilities.kind).toBe('data'));
    await act(async () => retry());
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
  });

  it('does nothing after the scope key changed', async () => {
    const { view, retry } = await withFailedRetry();
    await view.rerender(<Probe scopeKey="scope-2" />);
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing after the workspace changed', async () => {
    const { view, retry } = await withFailedRetry();
    await view.rerender(<Probe workspaceId={OVERVIEW_OTHER_WORKSPACE_ID} />);
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing after the API client was replaced', async () => {
    const { view, retry } = await withFailedRetry();
    mockApiClient = { synthetic: 2 };
    await view.rerender(<Probe />);
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing offline, and after the screen was left', async () => {
    const { view, retry } = await withFailedRetry();
    await act(async () => onlineManager.setOnline(false));
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    await view.unmount();
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing when an offline event arrived that no render has seen yet, and queues no paused replay', async () => {
    const { retry } = await withFailedRetry();
    let pausedFetches = -1;
    await act(async () => {
      onlineManager.setOnline(false);
      retry();
      pausedFetches = client
        .getQueryCache()
        .findAll({ queryKey: ['workspace-overview'] })
        .filter((query) => query.state.fetchStatus !== 'idle').length;
    });
    expect(pausedFetches).toBe(0);
    expect(mockCapabilities).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(latest().capabilities.kind).toBe('data'));
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
  });

  it('consults the live online state at the moment of pressing, not the last render', async () => {
    const { retry } = await withFailedRetry();
    const online = jest.spyOn(onlineManager, 'isOnline').mockReturnValue(false);
    await act(async () => retry());
    expect(online).toHaveBeenCalled();
    expect(mockCapabilities).not.toHaveBeenCalled();
    online.mockRestore();
    await act(async () => retry());
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
  });

  it("does nothing when this visit's exact query is gone or no longer failed, even though no render has noticed", async () => {
    const { retry } = await withFailedRetry();
    client.removeQueries({ queryKey: ['workspace-overview'] });
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing once the session is no longer ready', async () => {
    const { view, retry } = await withFailedRetry();
    await view.rerender(<Probe ready={false} />);
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing once the visit was refused', async () => {
    const { retry } = await withFailedRetry();
    mockReadiness.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'no'));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-overview'], type: 'active' });
    });
    await waitFor(() => expect(latest().refused).toBe(true));
    mockCapabilities.mockClear();
    await act(async () => retry());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing for the readiness read once readiness is no longer permitted', async () => {
    mockReadiness.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    const view = await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().readiness.kind).toBe('error'));
    const retry = failedRetry('readiness');
    await view.rerender(<Probe permissions={AGENT_PERMISSIONS} />);
    mockReadiness.mockClear();
    await act(async () => retry());
    expect(mockReadiness).not.toHaveBeenCalled();
  });

  it('retries readiness exactly once while it is current', async () => {
    mockReadiness.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    await render(<Probe />, { wrapper: Wrapper });
    await waitFor(() => expect(latest().readiness.kind).toBe('error'));
    mockReadiness.mockClear();
    await act(async () => failedRetry('readiness')());
    expect(mockReadiness).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(latest().readiness.kind).toBe('data'));
  });
});
