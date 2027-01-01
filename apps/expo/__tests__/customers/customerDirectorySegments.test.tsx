import { ApiError, type ApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Platform, Text } from 'react-native';

import {
  CustomerDirectorySegments,
  type DirectorySegmentBinding,
} from '@/customers/customerDirectorySegments';
import {
  TEST_SEGMENT_SCOPE,
  TEST_TAGS_PAGE,
  TEST_MEMBERS_PAGE,
} from '../utils/customerSegmentFixtures';

const mockApi = {} as ApiClient;
const mockUser = TEST_SEGMENT_SCOPE.userId;
const mockSessionId = TEST_SEGMENT_SCOPE.sessionId;
const mockWorkspace = { id: TEST_SEGMENT_SCOPE.workspaceId, permissions: ['inbox.read'] };
const mockCapability: WorkspaceWriteCapabilities = {
  workspaceId: mockWorkspace.id,
  memberId: TEST_SEGMENT_SCOPE.memberId,
  permissions: ['inbox.read'],
  currency: 'INR',
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: false,
};
let mockProof: WorkspaceWriteCapabilities | null;
let mockSessionPending: boolean;
const mockCapabilityHook = jest.fn();
const mockIsCurrent = (proof: WorkspaceWriteCapabilities | null) =>
  proof !== null && proof === mockProof && !mockSessionPending;
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockApi,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: mockUser }, session: { id: mockSessionId, userId: mockUser } },
      isPending: mockSessionPending,
      isRefetching: false,
    }),
  },
}));
jest.mock('@/workspaces/hooks/useWorkspaceWriteCapabilities', () => ({
  useWorkspaceWriteCapabilities: (options: unknown) => {
    mockCapabilityHook(options);
    return { capability: mockProof, isCurrent: mockIsCurrent, error: null };
  },
}));

let cache: QueryClient;
let epoch: number | null;
let rootCurrent: boolean;
let listeners: Set<() => void>;
let binding: DirectorySegmentBinding;
const mockTags = jest.fn();
const mockMembers = jest.fn();
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={cache}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}
function Fixture({ bound = true }: { bound?: boolean }) {
  return (
    <CustomerDirectorySegments binding={bound ? binding : undefined}>
      <Text>Existing customer directory</Text>
    </CustomerDirectorySegments>
  );
}
const notify = () => listeners.forEach((listener) => listener());
const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';
const originalPlatform = Platform.OS;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  jest.clearAllMocks();
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockProof = mockCapability;
  mockSessionPending = false;
  epoch = 1;
  rootCurrent = true;
  listeners = new Set();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  mockTags.mockResolvedValue(TEST_TAGS_PAGE);
  mockMembers.mockResolvedValue(TEST_MEMBERS_PAGE);
  binding = {
    client: mockApi,
    connection: { getSnapshot: () => epoch, subscribe },
    port: { listTags: mockTags, searchSegment: mockMembers },
    isCurrent: () => rootCurrent,
    subscribe,
  };
});
afterEach(() => {
  cache.clear();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
});

describe('prepared Customer Directory segment composition', () => {
  it('preserves the existing directory with no proof or transport when unavailable or native', async () => {
    const view = await render(<Fixture bound={false} />, { wrapper: Wrapper });
    expect(screen.getByText('Existing customer directory')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Customer segments' })).toBeNull();
    expect(mockCapabilityHook).not.toHaveBeenCalled();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    await view.rerender(<Fixture />);
    expect(mockCapabilityHook).not.toHaveBeenCalled();
    expect(mockTags).not.toHaveBeenCalled();
  });
  it('requires canonical proof and root binding before entry, then uses the exact expected member read', async () => {
    const view = await render(<Fixture />, { wrapper: Wrapper });
    expect(mockTags).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('button', { name: 'Customer segments' }));
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.queryByText('Existing customer directory')).toBeNull();
    expect(mockTags).toHaveBeenCalledWith(
      expect.objectContaining({
        memberId: TEST_SEGMENT_SCOPE.memberId,
        workspaceId: TEST_SEGMENT_SCOPE.workspaceId,
      }),
      { expectedMemberId: TEST_SEGMENT_SCOPE.memberId },
      expect.objectContaining({ isCurrent: expect.any(Function) })
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(screen.getByText('Existing customer directory')).toBeTruthy();
    await view.unmount();
  });
  it('old queued dispatch guard retires on offline/online ABA and old read cannot restore a tag', async () => {
    let resolve!: (result: typeof TEST_TAGS_PAGE) => void;
    mockTags.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    );
    await render(<Fixture />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Customer segments' }));
    await waitFor(() => expect(mockTags).toHaveBeenCalledTimes(1));
    const old = mockTags.mock.calls[0]![2].isCurrent as () => boolean;
    expect(old()).toBe(true);
    await act(async () => {
      epoch = null;
      notify();
      epoch = 2;
      notify();
      expect(old()).toBe(false);
      resolve(TEST_TAGS_PAGE);
    });
    await waitFor(() => expect(mockTags).toHaveBeenCalledTimes(2));
    expect(old()).toBe(false);
  });
  it('same-authority late rejection closes both prepared views and clears private cache', async () => {
    let reject!: (reason: Error) => void;
    mockTags.mockReturnValueOnce(
      new Promise((_done, fail) => {
        reject = fail;
      })
    );
    await render(<Fixture />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Customer segments' }));
    await waitFor(() => expect(mockTags).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(screen.getByText('Existing customer directory')).toBeTruthy();
    await act(async () => reject(new ApiError(403, 'forbidden', 'Forbidden')));
    expect(await screen.findByText(REFUSAL)).toBeTruthy();
    expect(screen.queryByText('Existing customer directory')).toBeNull();
    expect(mockTags).toHaveBeenCalledTimes(1);
  });
});
