import { ApiError, AiProposalScopeError } from '@repo/api-client';
import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';

import { AiCopilotPanel } from '@/aiCopilot';
import type { AiCopilotActorProof } from '@/aiCopilot/types';
import { DRAFT_STALE_AFTER_MS } from '@/aiCopilot/constants';

const mockRequest = jest.fn();
const mockPressHandlers = new Map<string, () => unknown>();
const mockSetString = jest.fn();
const ALL_PERMISSIONS = ['inbox.read', 'inbox.reply', 'products.read'];
type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching?: boolean;
  error: unknown;
};
let mockWorkspace: { id: string; permissions: string[] };
let mockSelectionReady: boolean;
let mockSession: MockSession;
let mockMemberId: string;
let mockProofAvailable: boolean;
let mockProofCurrent: boolean;
let mockClient: object;

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockClient,
  requestAiProposal: (...args: unknown[]) => mockRequest(...args),
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    // Records each button's latest handler by label so a test can keep it past the panel's retirement.
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockPressHandlers.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('expo-clipboard', () => ({
  setStringAsync: (...args: unknown[]) => mockSetString(...args),
}));

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const OTHER_WORKSPACE_ID = '9a9a9a9a-4e5f-4a6b-8c7d-9e0f1a2b3c4f';
const CONVERSATION_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OTHER_CONVERSATION_ID = '6e2d3c4b-5f60-4b7c-9d8e-0f1a2b3c4d5e';
const scopeIds = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };
const generatedAt = '2026-12-30T10:00:00.000Z';
const REPLY_LABEL = 'Suggested reply (you can edit it)';
const SUGGESTION = 'TEST-ONLY: Yes, the blue kurta is in stock.';

/** Builds a coherent signed-in session for a user and session id. */
function sessionFor(userId = 'test-user', sessionId = 'test-session'): MockSession {
  return {
    data: { user: { id: userId }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
}

/** Synthetic, deterministic proposals only; no model is ever called. */
const reply = (text = SUGGESTION) => ({
  proposal: { kind: 'suggest_reply', scope: scopeIds, text },
  draftOnly: true,
  generatedAt,
});
const line = {
  variantId: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
  quantity: 2,
  productName: 'TEST-ONLY Kurta',
  variantLabel: 'Blue / M',
  unitPriceMinor: 129900,
  currency: 'INR',
  availableQuantity: 4,
};
const draftOrder = {
  proposal: { kind: 'draft_order', scope: scopeIds, executable: false, lines: [line] },
  draftOnly: true,
  generatedAt,
};
const handoff = {
  proposal: {
    kind: 'handoff',
    scope: scopeIds,
    reason: 'disputed',
    summary: 'TEST-ONLY: Customer disputes a charge.',
    cause: 'provider',
  },
  draftOnly: true,
  generatedAt,
};

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let invalidateSpy: jest.SpyInstance;

/** The real React Query provider with a fresh client and the real theme provider. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
      })
  );
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

const MEMBER_A = 'e1111111-1111-4111-8111-111111111111';
const MEMBER_B = 'e2222222-2222-4222-8222-222222222222';

/** Synthetic fixture with the real canonical capability schema, never a fabricated workspace-list member. */
function actorProof(): AiCopilotActorProof {
  const capability =
    mockWorkspace && mockProofAvailable
      ? workspaceWriteCapabilitiesSchema.parse({
          workspaceId: mockWorkspace.id,
          memberId: mockMemberId,
          currency: 'INR',
          permissions: mockWorkspace.permissions,
          canCreateOrder: false,
          canCreateProduct: false,
          canAdjustStock: false,
        })
      : null;
  return {
    capability,
    isCurrent: (proof) =>
      mockProofAvailable &&
      mockProofCurrent &&
      proof !== null &&
      proof === capability &&
      proof.memberId === mockMemberId &&
      proof.workspaceId === mockWorkspace?.id &&
      proof.permissions.slice().sort().join(',') ===
        mockWorkspace.permissions.slice().sort().join(','),
  };
}

const panel = (conversationId = CONVERSATION_ID) => (
  <AiCopilotPanel conversationId={conversationId} actorProof={actorProof()} />
);

/** Opens the panel and asks for a draft the way a seller does. */
async function askForDraft() {
  const view = await render(panel(), { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'Draft with assistant' }));
  return view;
}

/** Reads the abort signal the panel passed to its n-th request. */
function signalOfCall(index = 0): AbortSignal {
  return (mockRequest.mock.calls[index]?.[2] as { signal: AbortSignal }).signal;
}

/** Returns the press handler the panel gave the button with this label on its latest render, to call later as a retained callback. */
function retainPress(name: string): () => unknown {
  const handler = mockPressHandlers.get(name);
  if (!handler) {
    throw new Error(`No press handler recorded for ${name}`);
  }
  return handler;
}

/** Names of every control that would send, create, pay or reserve; none may ever exist. */
const FORBIDDEN_CONTROLS = /send|create order|confirm|place order|mark paid|pay|reserve/i;

/** Joins the accessible names of all visible buttons. */
function buttonNames(): string {
  return screen
    .getAllByRole('button')
    .map((button) => String(button.props.accessibilityLabel ?? ''))
    .join('|');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPressHandlers.clear();
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...ALL_PERMISSIONS] };
  mockSelectionReady = true;
  mockSession = sessionFor();
  mockMemberId = MEMBER_A;
  mockProofAvailable = true;
  mockProofCurrent = true;
  mockClient = {};
  mockSetString.mockResolvedValue(true);
  invalidateSpy = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
});

afterEach(() => {
  invalidateSpy.mockRestore();
});

describe('AiCopilotPanel', () => {
  it('starts idle, makes no request on its own and explains that nothing is sent', async () => {
    await render(panel(), { wrapper: Wrapper });
    expect(
      screen.getByText(/never sends a message, creates an order or changes stock/i)
    ).toBeOnTheScreen();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('requests only for the live workspace and conversation, with the abort signal', async () => {
    mockRequest.mockResolvedValue(reply());
    await askForDraft();
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0]?.[1]).toEqual(scopeIds);
    expect(mockRequest.mock.calls[0]?.[2]).toEqual({
      signal: expect.any(AbortSignal),
      expectedMemberId: MEMBER_A,
    });
  });

  it('drops the old draft and callbacks on a same-session membership rebind', async () => {
    mockRequest.mockResolvedValue(reply());
    const view = await askForDraft();
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    const oldCopy = retainPress('Copy reply');
    mockMemberId = MEMBER_B;
    await view.rerender(panel());
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    await act(async () => oldCopy());
    expect(mockSetString).not.toHaveBeenCalled();
  });

  describe('identity and readiness', () => {
    it.each([
      ['no session yet', { data: null, isPending: false, error: null }],
      ['a pending session', { ...sessionFor(), isPending: true }],
      ['a session error', { ...sessionFor(), error: new Error('offline') }],
      [
        'a session that belongs to another user',
        {
          data: { user: { id: 'test-user' }, session: { id: 's', userId: 'someone-else' } },
          isPending: false,
          error: null,
        },
      ],
      [
        'a session without an id',
        {
          data: { user: { id: 'test-user' }, session: { id: '', userId: 'test-user' } },
          isPending: false,
          error: null,
        },
      ],
    ])('shows loading and offers no request with %s', async (_name, session) => {
      mockSession = session as MockSession;
      await render(panel(), { wrapper: Wrapper });
      expect(screen.getByText('Loading assistant…')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('shows loading while the workspace selection is not ready', async () => {
      mockSelectionReady = false;
      await render(panel(), { wrapper: Wrapper });
      expect(screen.getByText('Loading assistant…')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    });

    it.each(['inbox.read', 'inbox.reply', 'products.read'])(
      'shows a denial and makes no request when %s is missing',
      async (missing) => {
        mockWorkspace = {
          id: WORKSPACE_ID,
          permissions: ALL_PERMISSIONS.filter((p) => p !== missing),
        };
        await render(panel(), { wrapper: Wrapper });
        expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/i);
        expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
        expect(mockRequest).not.toHaveBeenCalled();
      }
    );

    it('shows loading, not a denial, while permissions are missing and the session is not ready', async () => {
      mockWorkspace = { id: WORKSPACE_ID, permissions: [] };
      mockSelectionReady = false;
      await render(panel(), { wrapper: Wrapper });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('Loading assistant…')).toBeOnTheScreen();
    });

    it.each([
      ['the session id changes', () => (mockSession = sessionFor('test-user', 'new-session'))],
      [
        'the signed-in user changes',
        () => (mockSession = sessionFor('other-user', 'test-session')),
      ],
      ['the API client changes', () => (mockClient = {})],
      [
        'the workspace changes',
        () => (mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...ALL_PERMISSIONS] }),
      ],
      [
        'the permission set changes',
        () =>
          (mockWorkspace = { id: WORKSPACE_ID, permissions: [...ALL_PERMISSIONS, 'orders.read'] }),
      ],
    ])(
      'retires the visit when %s: aborts the request, drops its late answer and keeps no private context',
      async (_name, change) => {
        const pending = deferred<ReturnType<typeof reply>>();
        mockRequest.mockReturnValue(pending.promise);
        const view = await askForDraft();
        expect(await screen.findByText('Preparing a draft…')).toBeOnTheScreen();
        change();
        await view.rerender(panel());
        expect(signalOfCall()).toHaveProperty('aborted', true);
        await act(async () => pending.resolve(reply('TEST-ONLY: late draft from the old visit')));
        expect(screen.queryByText(/late draft/)).toBeNull();
        expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
        expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
      }
    );

    it.each([
      ['the session id changes', () => (mockSession = sessionFor('test-user', 'new-session'))],
      ['the user changes', () => (mockSession = sessionFor('other-user', 'test-session'))],
      ['the client changes', () => (mockClient = {})],
      ['the conversation changes', () => undefined],
    ])('drops a shown draft when %s', async (name, change) => {
      mockRequest.mockResolvedValue(reply());
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      change();
      await view.rerender(
        panel(name === 'the conversation changes' ? OTHER_CONVERSATION_ID : CONVERSATION_ID)
      );
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(screen.queryByText(SUGGESTION)).toBeNull();
    });

    it('drops a shown draft and denies when permissions are lost', async () => {
      mockRequest.mockResolvedValue(reply());
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      mockWorkspace = { id: WORKSPACE_ID, permissions: ['inbox.read'] };
      await view.rerender(panel());
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/i);
    });

    it('drops a draft and an in-flight request when readiness is lost, and starts clean when it returns', async () => {
      mockRequest.mockResolvedValue(reply());
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      mockSelectionReady = false;
      await view.rerender(panel());
      expect(screen.getByText('Loading assistant…')).toBeOnTheScreen();
      expect(screen.queryByText(SUGGESTION)).toBeNull();
      mockSelectionReady = true;
      await view.rerender(panel());
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    });

    it('aborts a request in flight and discards its answer when readiness is lost', async () => {
      const pending = deferred<ReturnType<typeof reply>>();
      mockRequest.mockReturnValue(pending.promise);
      const view = await askForDraft();
      mockSession = { ...sessionFor(), isPending: true };
      await view.rerender(panel());
      expect(signalOfCall()).toHaveProperty('aborted', true);
      mockSession = sessionFor();
      await view.rerender(panel());
      await act(async () => pending.resolve(reply('TEST-ONLY: answer from before the outage')));
      expect(screen.queryByText(/before the outage/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    });

    it('aborts a request in flight when the panel unmounts', async () => {
      mockRequest.mockReturnValue(new Promise(() => undefined));
      const view = await askForDraft();
      await view.unmount();
      expect(signalOfCall()).toHaveProperty('aborted', true);
    });
  });

  describe('retained callbacks after retirement', () => {
    it('a retained Ask press cannot dispatch after the conversation changed', async () => {
      mockRequest.mockResolvedValue(reply());
      const view = await render(panel(), { wrapper: Wrapper });
      const retainedAsk = retainPress('Draft with assistant');
      await view.rerender(panel(OTHER_CONVERSATION_ID));
      await act(async () => {
        await retainedAsk();
      });
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('a retained Ask press cannot dispatch after the session changed or the panel unmounted', async () => {
      const view = await render(panel(), { wrapper: Wrapper });
      const retainedAsk = retainPress('Draft with assistant');
      mockSession = sessionFor('test-user', 'rotated-session');
      await view.rerender(panel());
      await act(async () => {
        await retainedAsk();
      });
      await view.unmount();
      await act(async () => {
        await retainedAsk();
      });
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('a retained Ask press cannot dispatch while readiness is lost', async () => {
      const view = await render(panel(), { wrapper: Wrapper });
      const retainedAsk = retainPress('Draft with assistant');
      mockSelectionReady = false;
      await view.rerender(panel());
      await act(async () => {
        await retainedAsk();
      });
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('a retained Copy press cannot reach the clipboard after the conversation changed', async () => {
      mockRequest.mockResolvedValue(reply());
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedCopy = retainPress('Copy reply');
      await view.rerender(panel(OTHER_CONVERSATION_ID));
      await act(async () => {
        await retainedCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
    });

    it('a retained Copy press cannot reach the clipboard after the session or client changed', async () => {
      mockRequest.mockResolvedValue(draftOrder);
      const view = await askForDraft();
      await screen.findByRole('button', { name: 'Copy summary' });
      const retainedCopy = retainPress('Copy summary');
      mockSession = sessionFor('other-user', 'other-session');
      await view.rerender(panel());
      await act(async () => {
        await retainedCopy();
      });
      mockClient = {};
      await view.rerender(panel());
      await act(async () => {
        await retainedCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
    });

    it('a retained Copy press cannot reach the clipboard while readiness is lost or after unmount', async () => {
      mockRequest.mockResolvedValue(reply());
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedCopy = retainPress('Copy reply');
      mockSelectionReady = false;
      await view.rerender(panel());
      await act(async () => {
        await retainedCopy();
      });
      mockSelectionReady = true;
      await view.unmount();
      await act(async () => {
        await retainedCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
    });

    it('a retained Copy press cannot reach the clipboard after a refusal latched', async () => {
      mockRequest
        .mockResolvedValueOnce(reply())
        .mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedCopy = retainPress('Copy reply');
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
      await act(async () => {
        await retainedCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
    });

    it('a copy that was already pressed while live still copies the exact text once', async () => {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
      await waitFor(() => expect(mockSetString).toHaveBeenCalledTimes(1));
      expect(mockSetString).toHaveBeenCalledWith(SUGGESTION);
    });
  });

  describe('retained callbacks after a draft or attempt was retired', () => {
    const OLD_TEXT = 'TEST-ONLY: discarded private draft text';

    /** Loses and then regains the same identity, the way a session refetch or a brief outage does. */
    async function loseAndRecoverSameIdentity(
      view: Awaited<ReturnType<typeof render>>,
      outage: Partial<MockSession>
    ) {
      mockSession = { ...sessionFor(), ...outage };
      await view.rerender(panel());
      mockSession = sessionFor();
      await view.rerender(panel());
    }

    it.each([
      ['the session is pending', { isPending: true }],
      ['the session is refetching', { isRefetching: true }],
      ['the session errored', { error: new Error('TEST-ONLY network') }],
    ])(
      'a retained Copy press cannot copy the old draft after %s and the same identity returns',
      async (_name, outage) => {
        mockRequest.mockResolvedValue(reply(OLD_TEXT));
        const view = await askForDraft();
        await screen.findByLabelText(REPLY_LABEL);
        const retainedCopy = retainPress('Copy reply');
        await loseAndRecoverSameIdentity(view, outage as Partial<MockSession>);
        await act(async () => {
          await retainedCopy();
        });
        expect(mockSetString).not.toHaveBeenCalled();
        expect(screen.queryByText(OLD_TEXT)).toBeNull();
      }
    );

    it.each([
      ['the session is pending', { isPending: true }],
      ['the session is refetching', { isRefetching: true }],
      ['workspace selection is not ready', {}],
    ])(
      'a retained Ask press cannot dispatch after %s and the same identity returns',
      async (name, outage) => {
        const view = await render(panel(), { wrapper: Wrapper });
        const retainedAsk = retainPress('Draft with assistant');
        if (name === 'workspace selection is not ready') {
          mockSelectionReady = false;
          await view.rerender(panel());
          mockSelectionReady = true;
          await view.rerender(panel());
        } else {
          await loseAndRecoverSameIdentity(view, outage as Partial<MockSession>);
        }
        await act(async () => {
          await retainedAsk();
        });
        expect(mockRequest).not.toHaveBeenCalled();
      }
    );

    it('treats a refetching session as not ready: nothing is shown or requested while it lasts', async () => {
      mockRequest.mockResolvedValue(reply(OLD_TEXT));
      const view = await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      mockSession = { ...sessionFor(), isRefetching: true };
      await view.rerender(panel());
      expect(screen.getByText('Loading assistant…')).toBeOnTheScreen();
      expect(screen.queryByText(OLD_TEXT)).toBeNull();
      mockSession = sessionFor();
      await view.rerender(panel());
      expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    });

    it('a retained Copy press of a rejected draft cannot copy it, even when a new draft is shown', async () => {
      mockRequest.mockResolvedValueOnce(reply(OLD_TEXT)).mockResolvedValueOnce(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedOldCopy = retainPress('Copy reply');
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      await act(async () => {
        await retainedOldCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      await screen.findByLabelText(REPLY_LABEL);
      await act(async () => {
        await retainedOldCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
      expect(screen.queryByText(OLD_TEXT)).toBeNull();
    });

    it('a retained Copy press of a canceled attempt cannot copy anything', async () => {
      const pending = deferred<ReturnType<typeof reply>>();
      mockRequest.mockResolvedValueOnce(reply(OLD_TEXT)).mockReturnValueOnce(pending.promise);
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedOldCopy = retainPress('Copy reply');
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
      await act(async () => {
        await retainedOldCopy();
      });
      await act(async () => pending.resolve(reply('TEST-ONLY: late answer after cancel')));
      expect(mockSetString).not.toHaveBeenCalled();
      expect(screen.queryByText(/late answer after cancel/)).toBeNull();
    });

    it('a new draft retires the previous draft: the old Copy no-ops and only the new text is copied', async () => {
      mockRequest.mockResolvedValueOnce(reply(OLD_TEXT)).mockResolvedValueOnce(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedOldCopy = retainPress('Copy reply');
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      await waitFor(() => expect(screen.getByDisplayValue(SUGGESTION)).toBeOnTheScreen());
      await act(async () => {
        await retainedOldCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
      await waitFor(() => expect(mockSetString).toHaveBeenCalledTimes(1));
      expect(mockSetString).toHaveBeenCalledWith(SUGGESTION);
    });

    it('a retained Ask press from an earlier generation cannot start another request after a newer one', async () => {
      const pending = deferred<ReturnType<typeof reply>>();
      mockRequest.mockReturnValueOnce(pending.promise).mockResolvedValue(reply());
      await render(panel(), { wrapper: Wrapper });
      const retainedFirstAsk = retainPress('Draft with assistant');
      await fireEvent.press(screen.getByRole('button', { name: 'Draft with assistant' }));
      expect(mockRequest).toHaveBeenCalledTimes(1);
      await act(async () => {
        await retainedFirstAsk();
      });
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it('a retained Reject press from an earlier generation cannot discard the newer draft', async () => {
      mockRequest.mockResolvedValueOnce(reply(OLD_TEXT)).mockResolvedValueOnce(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedOldReject = retainPress('Reject draft');
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      await waitFor(() => expect(screen.getByDisplayValue(SUGGESTION)).toBeOnTheScreen());
      await act(async () => {
        await retainedOldReject();
      });
      expect(screen.getByDisplayValue(SUGGESTION)).toBeOnTheScreen();
    });

    it('drops an answer to an attempt that was superseded before it came back', async () => {
      const first = deferred<ReturnType<typeof reply>>();
      mockRequest.mockReturnValueOnce(first.promise);
      const view = await askForDraft();
      mockSelectionReady = false;
      await view.rerender(panel());
      mockSelectionReady = true;
      await view.rerender(panel());
      mockRequest.mockResolvedValueOnce(reply());
      await fireEvent.press(screen.getByRole('button', { name: 'Draft with assistant' }));
      await screen.findByDisplayValue(SUGGESTION);
      await act(async () => first.resolve(reply(OLD_TEXT)));
      expect(screen.queryByText(OLD_TEXT)).toBeNull();
      expect(screen.getByDisplayValue(SUGGESTION)).toBeOnTheScreen();
    });
  });

  describe('refusal latch', () => {
    it.each([401, 403, 404])(
      'latches a %i refusal into a denial, drops the request state and refreshes workspace capabilities',
      async (status) => {
        mockRequest.mockRejectedValue(new ApiError(status, 'refused', 'TEST-ONLY server text'));
        await askForDraft();
        expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
        expect(screen.queryByText(/server text/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
      }
    );

    it('stays denied on re-render of the same scope and cannot be re-requested by a retained press', async () => {
      mockRequest.mockRejectedValue(new ApiError(403, 'forbidden', 'x'));
      const view = await render(panel(), { wrapper: Wrapper });
      const retainedAsk = retainPress('Draft with assistant');
      await fireEvent.press(screen.getByRole('button', { name: 'Draft with assistant' }));
      await screen.findByRole('alert');
      await view.rerender(panel());
      expect(screen.getByRole('alert')).toBeOnTheScreen();
      await act(async () => {
        await retainedAsk();
      });
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it('clears the denial only when the scope actually changes', async () => {
      mockRequest.mockRejectedValue(new ApiError(404, 'conversation_not_found', 'x'));
      const view = await askForDraft();
      await screen.findByRole('alert');
      await view.rerender(panel(OTHER_CONVERSATION_ID));
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    });

    it('ignores a refusal that arrives after the visit was retired', async () => {
      const pending = deferred<ReturnType<typeof reply>>();
      mockRequest.mockReturnValue(pending.promise);
      const view = await askForDraft();
      await view.rerender(panel(OTHER_CONVERSATION_ID));
      await act(async () => pending.reject(new ApiError(403, 'forbidden', 'x')));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    });

    it('does not latch a 503 (not configured) or a network failure', async () => {
      mockRequest.mockRejectedValueOnce(new ApiError(503, 'service_unavailable', 'x'));
      await askForDraft();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /not set up for this workspace yet/
      );
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    });
  });

  describe('canceled state', () => {
    it('cancels while loading, aborts the request, says so and drops the late answer', async () => {
      const pending = deferred<ReturnType<typeof reply>>();
      mockRequest.mockReturnValue(pending.promise);
      await askForDraft();
      expect(await screen.findByText('Preparing a draft…')).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
      expect(signalOfCall()).toHaveProperty('aborted', true);
      expect(screen.getByText('Request canceled. Nothing was drafted.')).toBeOnTheScreen();
      await act(async () => pending.resolve(reply('TEST-ONLY: answer after cancel')));
      expect(screen.queryByText(/after cancel/)).toBeNull();
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(screen.getByRole('button', { name: 'Ask again' })).toBeOnTheScreen();
    });

    it('lets the seller ask again after a cancel, and only the new answer is shown', async () => {
      const first = deferred<ReturnType<typeof reply>>();
      mockRequest
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(reply('TEST-ONLY: second answer'));
      await askForDraft();
      await fireEvent.press(await screen.findByRole('button', { name: 'Cancel' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      expect((await screen.findByLabelText(REPLY_LABEL)).props.value).toBe(
        'TEST-ONLY: second answer'
      );
      await act(async () => first.resolve(reply('TEST-ONLY: first answer')));
      expect(screen.getByLabelText(REPLY_LABEL).props.value).toBe('TEST-ONLY: second answer');
    });

    it('shows the retired message, with a retry, for a request that was dropped as no longer current', async () => {
      const { AiCopilotRetiredError } = jest.requireActual('@/aiCopilot/utils');
      mockRequest.mockRejectedValueOnce(new AiCopilotRetiredError());
      await askForDraft();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /canceled because the conversation or your session changed/
      );
      expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    });
  });

  describe('reply review', () => {
    it('previews, lets the seller edit, and copies the edited text only', async () => {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      const field = await screen.findByLabelText(REPLY_LABEL);
      expect(field.props.value).toBe(SUGGESTION);
      expect(
        screen.getByText(/Draft only\. Review it before you use it\. Nothing has been sent/)
      ).toBeOnTheScreen();
      await fireEvent.changeText(field, '  TEST-ONLY: Yes, and it ships today.  ');
      expect(screen.getByText('You edited this suggestion.')).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
      await waitFor(() =>
        expect(mockSetString).toHaveBeenCalledWith('TEST-ONLY: Yes, and it ships today.')
      );
      expect(
        await screen.findByText(
          /Copied\. Paste it into the composer yourself; nothing has been sent/
        )
      ).toBeOnTheScreen();
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it('resets an edit back to the suggestion', async () => {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      await fireEvent.changeText(await screen.findByLabelText(REPLY_LABEL), 'changed');
      await fireEvent.press(screen.getByRole('button', { name: 'Reset to suggestion' }));
      expect(screen.getByLabelText(REPLY_LABEL).props.value).toBe(SUGGESTION);
      expect(screen.queryByRole('button', { name: 'Reset to suggestion' })).toBeNull();
    });

    it('cannot copy an emptied reply', async () => {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      await fireEvent.changeText(await screen.findByLabelText(REPLY_LABEL), '   ');
      expect(screen.getByRole('button', { name: 'Copy reply' })).toBeDisabled();
    });

    it('tells the seller when the clipboard refuses, and when it throws', async () => {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      mockSetString.mockResolvedValueOnce(false);
      await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
      expect(await screen.findByText(/Could not copy/)).toBeOnTheScreen();
      mockSetString.mockRejectedValueOnce(new Error('denied'));
      await fireEvent.press(screen.getByRole('button', { name: 'Copy reply' }));
      expect(await screen.findByText(/Could not copy/)).toBeOnTheScreen();
    });

    it('rejects the draft, discards it, and lets the seller ask again', async () => {
      mockRequest
        .mockResolvedValueOnce(reply())
        .mockResolvedValueOnce(reply('TEST-ONLY: second draft'));
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      await fireEvent.press(screen.getByRole('button', { name: 'Reject draft' }));
      expect(screen.getByText('Draft rejected. Nothing was sent or saved.')).toBeOnTheScreen();
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(mockSetString).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      expect((await screen.findByLabelText(REPLY_LABEL)).props.value).toBe(
        'TEST-ONLY: second draft'
      );
    });
  });

  describe('draft order review', () => {
    it('shows catalog price, stock and total, says it is not an order, and offers only copy and reject', async () => {
      mockRequest.mockResolvedValue(draftOrder);
      await askForDraft();
      expect(
        await screen.findByText(
          /It is not created: no stock is held and nothing is recorded as confirmed or paid/
        )
      ).toBeOnTheScreen();
      expect(screen.getByText('TEST-ONLY Kurta (Blue / M)')).toBeOnTheScreen();
      expect(screen.getByText(/2 × ₹1,299\.00 = ₹2,598\.00/)).toBeOnTheScreen();
      expect(screen.getByText('4 available when checked')).toBeOnTheScreen();
      expect(screen.getByText('Total ₹2,598.00')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Copy summary' })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Reject draft' })).toBeOnTheScreen();
    });

    it('copies a summary that says nothing was created', async () => {
      mockRequest.mockResolvedValue(draftOrder);
      await askForDraft();
      await fireEvent.press(await screen.findByRole('button', { name: 'Copy summary' }));
      await waitFor(() => expect(mockSetString).toHaveBeenCalledTimes(1));
      expect(mockSetString.mock.calls[0]?.[0]).toBe(
        'Draft order (not created):\n2 x TEST-ONLY Kurta (Blue / M) at ₹1,299.00\nTotal: ₹2,598.00'
      );
    });
  });

  describe('handoff', () => {
    it('shows the reason and summary and can only be dismissed', async () => {
      mockRequest.mockResolvedValue(handoff);
      await askForDraft();
      expect(await screen.findByText('Needs a person')).toBeOnTheScreen();
      expect(screen.getByText('The request is disputed.')).toBeOnTheScreen();
      expect(screen.getByText('TEST-ONLY: Customer disputes a charge.')).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.getByText('Draft rejected. Nothing was sent or saved.')).toBeOnTheScreen();
    });
  });

  describe('failures', () => {
    it.each([
      [503, 'service_unavailable', /not set up for this workspace yet/, false],
      [422, 'validation_failed', /no messages the assistant can read yet/, false],
      [429, 'rate_limited', /Too many requests/, true],
      [500, 'internal_error', /Check your connection/, true],
    ])('maps a %i response to fixed text (retry: %s)', async (status, code, message, retryable) => {
      mockRequest.mockRejectedValue(
        new ApiError(status, code, 'TEST-ONLY server text leaks nothing')
      );
      await askForDraft();
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.queryByText(/server text/)).toBeNull();
      expect(!!screen.queryByRole('button', { name: 'Try again' })).toBe(retryable);
    });

    it('offers a retry after a network failure and recovers on the next try', async () => {
      mockRequest.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(reply());
      await askForDraft();
      expect(await screen.findByRole('alert')).toHaveTextContent(/Check your connection/);
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
      expect(mockRequest).toHaveBeenCalledTimes(2);
    });

    it('discards an answer for another conversation and says so', async () => {
      mockRequest.mockRejectedValue(new AiProposalScopeError());
      await askForDraft();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /different conversation and was discarded/
      );
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    });
  });

  it('warns that an old draft may be out of date and offers a fresh one', async () => {
    jest.useFakeTimers();
    try {
      mockRequest.mockResolvedValue(reply());
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      expect(screen.queryByText(/more than a few minutes old/)).toBeNull();
      await act(async () => {
        jest.advanceTimersByTime(DRAFT_STALE_AFTER_MS + 1);
      });
      expect(screen.getByText(/more than a few minutes old/)).toBeOnTheScreen();
      mockRequest.mockResolvedValue(reply('TEST-ONLY: refreshed'));
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      expect((await screen.findByLabelText(REPLY_LABEL)).props.value).toBe('TEST-ONLY: refreshed');
      expect(screen.queryByText(/more than a few minutes old/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a stale "Ask again" replaces the draft and retires the old Copy without a reject', async () => {
    jest.useFakeTimers();
    try {
      mockRequest
        .mockResolvedValueOnce(reply('TEST-ONLY: first private draft'))
        .mockResolvedValueOnce(reply('TEST-ONLY: refreshed'));
      await askForDraft();
      await screen.findByLabelText(REPLY_LABEL);
      const retainedOldCopy = retainPress('Copy reply');
      await act(async () => {
        jest.advanceTimersByTime(DRAFT_STALE_AFTER_MS + 1);
      });
      await fireEvent.press(screen.getByRole('button', { name: 'Ask again' }));
      expect((await screen.findByLabelText(REPLY_LABEL)).props.value).toBe('TEST-ONLY: refreshed');
      await act(async () => {
        await retainedOldCopy();
      });
      expect(mockSetString).not.toHaveBeenCalled();
      expect(screen.queryByDisplayValue(/first private draft/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['a reply', reply()],
    ['a draft order', draftOrder],
    ['a handoff', handoff],
  ])('never offers a send, order, payment or stock control for %s', async (_name, result) => {
    mockRequest.mockResolvedValue(result);
    await askForDraft();
    await screen.findByText(/Draft only/);
    expect(buttonNames()).not.toMatch(FORBIDDEN_CONTROLS);
  });
});

describe('AiCopilotPanel offline asking', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('sends nothing while offline, says so, and does not fire a queued request on reconnect', async () => {
    onlineManager.setOnline(false);
    await askForDraft();
    expect(await screen.findByText(/You are offline, so nothing was requested/i)).toBeOnTheScreen();
    expect(mockRequest).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
  });

  it("asks again only on the seller's own press once online", async () => {
    mockRequest.mockResolvedValue(reply());
    onlineManager.setOnline(false);
    await askForDraft();
    await screen.findByText(/You are offline/i);
    onlineManager.setOnline(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });
});
