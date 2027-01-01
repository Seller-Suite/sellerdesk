import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useAiProposal } from '@/aiCopilot/hooks';
import { AiCopilotRetiredError } from '@/aiCopilot/utils';

const mockRequest = jest.fn();

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => ({}),
  requestAiProposal: (...args: unknown[]) => mockRequest(...args),
}));

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const MEMBER_ID = 'e1111111-1111-4111-8111-111111111111';
const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let queryClient: QueryClient;

/** The real React Query provider with the test's fresh client. */
function Wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** Renders the hook with live-state readers the test controls. */
async function renderProposalHook(state: { live: boolean; currentAttempt: number }) {
  return renderHook(
    () =>
      useAiProposal({
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        conversationId: CONVERSATION_ID,
        scopeKey: 'scope',
        isLive: () => state.live,
        isAttemptCurrent: (attempt) => state.currentAttempt === attempt,
        onRefusal: jest.fn(),
      }),
    { wrapper: Wrapper }
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
});

describe('useAiProposal attempt guard', () => {
  it('does not dispatch an attempt that is already stale', async () => {
    const state = { live: true, currentAttempt: 2 };
    const { result } = await renderProposalHook(state);
    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBeInstanceOf(AiCopilotRetiredError);
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('does not dispatch when the visit is no longer live', async () => {
    const state = { live: false, currentAttempt: 1 };
    const { result } = await renderProposalHook(state);
    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBeInstanceOf(AiCopilotRetiredError);
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('drops the answer when the attempt was superseded while the request was in flight', async () => {
    const state = { live: true, currentAttempt: 1 };
    mockRequest.mockImplementation(async () => {
      state.currentAttempt = 2;
      return { proposal: 'TEST-ONLY stale answer' };
    });
    const { result } = await renderProposalHook(state);
    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBeInstanceOf(AiCopilotRetiredError);
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('drops the answer when the visit went stale while the request was in flight', async () => {
    const state = { live: true, currentAttempt: 1 };
    mockRequest.mockImplementation(async () => {
      state.live = false;
      return { proposal: 'TEST-ONLY stale answer' };
    });
    const { result } = await renderProposalHook(state);
    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBeInstanceOf(AiCopilotRetiredError);
    });
  });

  it('drops the answer when the request was aborted', async () => {
    const state = { live: true, currentAttempt: 1 };
    const { result } = await renderProposalHook(state);
    mockRequest.mockImplementation(async (_client, _scope, options: { signal: AbortSignal }) => {
      result.current.cancel();
      expect(options.signal.aborted).toBe(true);
      return { proposal: 'TEST-ONLY stale answer' };
    });
    await act(async () => {
      await expect(result.current.mutateAsync(1)).rejects.toBeInstanceOf(AiCopilotRetiredError);
    });
  });

  it('accepts the answer for the live, current, unaborted attempt', async () => {
    const state = { live: true, currentAttempt: 1 };
    mockRequest.mockResolvedValue({ proposal: 'TEST-ONLY answer' });
    const { result } = await renderProposalHook(state);
    await act(async () => {
      await expect(result.current.mutateAsync(1)).resolves.toEqual({
        proposal: 'TEST-ONLY answer',
      });
    });
    expect(mockRequest.mock.calls[0]?.[2]).toEqual({
      signal: expect.any(AbortSignal),
      expectedMemberId: MEMBER_ID,
    });
  });
});
