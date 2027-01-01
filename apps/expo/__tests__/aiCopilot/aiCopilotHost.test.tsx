import { createApiClient } from '@repo/api-client';
import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { AiCopilotHost } from '@/aiCopilot';
import type { AiCopilotActorProof } from '@/aiCopilot/types';

const mockPressHandlers = new Map<string, () => unknown>();
// The close callback the shared dialog was last given, kept so a test can call it after it was retired.
const mockCloseHandlers: (() => void)[] = [];
let invalidateSpy: jest.SpyInstance;
let mockQueryClient: QueryClient;
const mockSetString = jest.fn();
const ALL_PERMISSIONS = ['inbox.read', 'inbox.reply', 'products.read'];
type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
};
let mockWorkspace: { id: string; permissions: string[] } | null;
let mockSession: MockSession;
let mockMemberId: string;
let mockProofAvailable: boolean;
let mockProofCurrent: boolean;
let mockClient: ReturnType<typeof createApiClient>;
let mockFetch: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockClient,
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    // Records each button's latest handler by label so a test can keep it past the opening's retirement.
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockPressHandlers.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
    Modal: (props: { isOpen: boolean; onClose: () => void }) => {
      if (props.isOpen) mockCloseHandlers.push(props.onClose);
      return createElement(actual.Modal, props);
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
const scope = { workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID };
const generatedAt = '2026-12-30T10:00:00.000Z';
const REPLY_LABEL = 'Suggested reply (you can edit it)';
const OLD_TEXT = 'TEST-ONLY: private draft from the first opening';
const NEW_TEXT = 'TEST-ONLY: draft from the second opening';

/** Synthetic, deterministic proposals only; no model is ever called. */
const replyBody = (text: string, memberId = mockMemberId) => ({
  memberId,
  proposal: { kind: 'suggest_reply', scope, text },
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
const draftOrderBody = (executable: boolean) => ({
  memberId: mockMemberId,
  proposal: { kind: 'draft_order', scope, executable, lines: [line] },
  draftOnly: true,
  generatedAt,
});

/** The typed error body the server sends for a refusal. */
const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: 'TEST-ONLY server text' } }, { status });

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Builds a coherent signed-in session for a user and session id. */
function sessionFor(userId = 'test-user', sessionId = 'test-session'): MockSession {
  return {
    data: { user: { id: userId }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
}

/** The real React Query provider with a fresh client and the real theme provider. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
      })
  );
  useLayoutEffect(() => {
    mockQueryClient = client;
  }, [client]);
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
      mockWorkspace !== null &&
      proof.workspaceId === mockWorkspace.id &&
      proof.permissions.slice().sort().join(',') ===
        mockWorkspace.permissions.slice().sort().join(','),
  };
}

const host = (conversationId = CONVERSATION_ID) => (
  <AiCopilotHost conversationId={conversationId} actorProof={actorProof()} />
);

/** Sets the window width that useIsWideLayout reads through useWindowDimensions. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Returns the press handler the host gave the button with this label on its latest render. */
function retainPress(name: string): () => unknown {
  const handler = mockPressHandlers.get(name);
  if (!handler) {
    throw new Error(`No press handler recorded for ${name}`);
  }
  return handler;
}

/** The abort signal of the n-th request the host's panel made. */
function signalOfCall(index = 0): AbortSignal {
  return mockFetch.mock.calls[index]?.[1]?.signal as AbortSignal;
}

/** Presses the entry button to open the assistant. */
async function openAssistant() {
  await fireEvent.press(screen.getByRole('button', { name: 'Assistant' }));
}

/** Presses the dialog's own button that asks for a draft. */
async function askForDraft(name = 'Draft with assistant') {
  await fireEvent.press(screen.getByRole('button', { name }));
}

/** Closes the dialog with its close control. */
async function closeAssistant() {
  await fireEvent.press(screen.getByRole('button', { name: 'Close assistant' }));
}

/** Names of every control that would send, create, pay or reserve; none may ever exist. */
const FORBIDDEN_CONTROLS = /send|create order|confirm|place order|mark paid|pay|reserve/i;

beforeEach(() => {
  jest.clearAllMocks();
  mockPressHandlers.clear();
  mockCloseHandlers.length = 0;
  onlineManager.setOnline(true);
  setWindowWidth(1280);
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...ALL_PERMISSIONS] };
  mockSession = sessionFor();
  mockMemberId = MEMBER_A;
  mockProofAvailable = true;
  mockProofCurrent = true;
  mockFetch = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(replyBody(OLD_TEXT))
  );
  mockClient = createApiClient('http://api.test', { fetch: mockFetch });
  mockSetString.mockResolvedValue(true);
  invalidateSpy = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
});

afterEach(() => {
  invalidateSpy.mockRestore();
});

describe('AiCopilotHost', () => {
  it('shows no entry point without the assistant grants, and makes no request', async () => {
    mockWorkspace = { id: WORKSPACE_ID, permissions: ['inbox.read', 'inbox.reply'] };
    const view = await render(host(), { wrapper: Wrapper });
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    mockWorkspace = null;
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('opens an idle dialog with the draft-only explanation and requests nothing by itself', async () => {
    await render(host(), { wrapper: Wrapper });
    expect(screen.queryByText(/never sends a message/i)).toBeNull();
    await openAssistant();
    expect(
      screen.getByText(/never sends a message, creates an order or changes stock/i)
    ).toBeOnTheScreen();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('asks only for this conversation of this workspace, as one POST bound to the active member', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/ai-copilot/conversations/${CONVERSATION_ID}/proposals/actor-bound`
    );
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER_A });
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('never displays a proposal attested to a different member', async () => {
    mockFetch.mockResolvedValue(Response.json(replyBody(OLD_TEXT, MEMBER_B)));
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy reply' })).toBeNull();
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('shows an unavailable assistant (503, no provider) as final, with fixed text and no retry', async () => {
    mockFetch.mockResolvedValue(refusal(503, 'service_unavailable'));
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByText(/not set up for this workspace yet/i)).toBeOnTheScreen();
    expect(screen.queryByText(/TEST-ONLY server text/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a draft order that claims to be executable and shows nothing from it', async () => {
    mockFetch.mockResolvedValue(Response.json(draftOrderBody(true)));
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByText(/Could not prepare a draft/i)).toBeOnTheScreen();
    expect(screen.queryByText(/TEST-ONLY Kurta/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy summary' })).toBeNull();
  });

  it('shows a valid draft order as a preview with no send, order, payment or stock control', async () => {
    mockFetch.mockResolvedValue(Response.json(draftOrderBody(false)));
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByRole('button', { name: 'Copy summary' })).toBeOnTheScreen();
    const names = screen
      .getAllByRole('button')
      .map((button) => String(button.props.accessibilityLabel ?? ''))
      .join('|');
    expect(names).not.toMatch(FORBIDDEN_CONTROLS);
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('closing aborts the request in flight and a late answer never reaches the screen or clipboard', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValue(pending.promise);
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    await closeAssistant();
    expect(signalOfCall()).toHaveProperty('aborted', true);
    await act(async () => pending.resolve(Response.json(replyBody(OLD_TEXT))));
    expect(screen.queryByText(OLD_TEXT)).toBeNull();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('reopening starts a new opening with nothing from the old one', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    await closeAssistant();
    await openAssistant();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
    expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a close and a reopen pressed in one batch leave it closed and keep nothing of the old draft', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByDisplayValue(OLD_TEXT)).toBeOnTheScreen();
    const close = mockCloseHandlers.at(-1)!;
    const open = retainPress('Assistant');
    await act(async () => {
      close();
      open();
    });
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    await openAssistant();
    expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
  });

  it('retained Copy and Ask presses of a closed opening do nothing, even after a new draft is shown', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const retainedFirstAsk = retainPress('Draft with assistant');
    await askForDraft();
    await screen.findByLabelText(REPLY_LABEL);
    const retainedCopy = retainPress('Copy reply');
    await closeAssistant();
    await act(async () => {
      await retainedCopy();
      await retainedFirstAsk();
    });
    expect(mockSetString).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockFetch.mockResolvedValue(Response.json(replyBody(NEW_TEXT)));
    await openAssistant();
    await askForDraft();
    expect(await screen.findByDisplayValue(NEW_TEXT)).toBeOnTheScreen();
    await act(async () => {
      await retainedCopy();
      await retainedFirstAsk();
    });
    expect(mockSetString).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(OLD_TEXT)).toBeNull();
  });

  it('closes when the conversation changes and does not bring back the old opening when it returns', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    await screen.findByLabelText(REPLY_LABEL);
    await view.rerender(host(OTHER_CONVERSATION_ID));
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    await openAssistant();
    expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('closes when the workspace changes or the grants are lost', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...ALL_PERMISSIONS] };
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    await openAssistant();
    expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
    mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: ['inbox.read'] };
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('has a disabled entry button, opens nothing and requests nothing while the session is not ready', async () => {
    mockSession = { ...sessionFor(), isRefetching: true };
    await render(host(), { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeDisabled();
    await openAssistant();
    expect(screen.queryByRole('button', { name: 'Draft with assistant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  describe.each([
    ['wide', 1280, undefined],
    ['narrow', 390, 24],
  ])('on a %s layout', (_name, width, expectedTopPadding) => {
    it('opens the same assistant with equivalent capabilities and the safe-area inset only when full screen', async () => {
      setWindowWidth(width);
      await render(
        <AiCopilotHost conversationId={CONVERSATION_ID} actorProof={actorProof()} topInset={24} />,
        {
          wrapper: Wrapper,
        }
      );
      await openAssistant();
      const dialog = screen
        .getAllByLabelText('Assistant')
        .find((node) => node.props.accessibilityViewIsModal);
      expect(dialog).toBeDefined();
      expect(dialog?.props.style?.paddingTop).toBe(expectedTopPadding);
      expect(screen.getByRole('button', { name: 'Draft with assistant' })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Close assistant' })).toBeOnTheScreen();
    });
  });
});

describe('AiCopilotHost retained callbacks and late refusals', () => {
  /** The close callback the open dialog was given on its latest render. */
  const latestClose = () => mockCloseHandlers.at(-1)!;
  const isDialogOpen = () =>
    screen.queryByRole('button', { name: 'Draft with assistant' }) !== null;

  it('an old Close of a closed opening cannot close the next opening of the same conversation', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const oldClose = latestClose();
    await closeAssistant();
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    await act(async () => oldClose());
    expect(isDialogOpen()).toBe(true);
  });

  it('an old Close from conversation A cannot close the opening of conversation B', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const oldClose = latestClose();
    await view.rerender(host(OTHER_CONVERSATION_ID));
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    await act(async () => oldClose());
    expect(isDialogOpen()).toBe(true);
  });

  it('an old Open kept from before A, B, A starts nothing', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    const oldOpen = retainPress('Assistant');
    await view.rerender(host(OTHER_CONVERSATION_ID));
    await view.rerender(host());
    await act(async () => oldOpen());
    expect(isDialogOpen()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
  });

  it('an old Open cannot replace an opening that is already showing a draft', async () => {
    await render(host(), { wrapper: Wrapper });
    const oldOpen = retainPress('Assistant');
    await openAssistant();
    await askForDraft();
    expect(await screen.findByDisplayValue(OLD_TEXT)).toBeOnTheScreen();
    await act(async () => oldOpen());
    expect(screen.getByDisplayValue(OLD_TEXT)).toBeOnTheScreen();
  });

  it('an old Open cannot act while the session is refetching, even from the same identity', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    const oldOpen = retainPress('Assistant');
    mockSession = { ...sessionFor(), isRefetching: true };
    await view.rerender(host());
    await act(async () => oldOpen());
    expect(isDialogOpen()).toBe(false);
    mockSession = sessionFor();
    await view.rerender(host());
    await act(async () => oldOpen());
    expect(isDialogOpen()).toBe(false);
  });

  it('a late 403 from a closed opening whose request ignored the abort denies the reopened one', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    await closeAssistant();
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
    expect(isDialogOpen()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    expect(screen.queryByText(/TEST-ONLY server text/)).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
  });

  it('a refusal of the live opening stays denied across later openings until the identity changes', async () => {
    mockFetch.mockResolvedValueOnce(refusal(403, 'forbidden'));
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    await view.rerender(host());
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    mockSession = sessionFor('test-user', 'renewed-session');
    await view.rerender(host());
    expect(screen.queryByRole('alert')).toBeNull();
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a latched denial is gone when the seller moves away and comes back, because the identity changed', async () => {
    mockFetch.mockResolvedValueOnce(refusal(403, 'forbidden'));
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await view.rerender(host(OTHER_CONVERSATION_ID));
    expect(screen.queryByRole('alert')).toBeNull();
    await view.rerender(host());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeOnTheScreen();
  });

  it('an Open callback built while the session was not ready opens nothing, even when called directly', async () => {
    mockSession = { ...sessionFor(), isRefetching: true };
    await render(host(), { wrapper: Wrapper });
    const notReadyOpen = retainPress('Assistant');
    await act(async () => notReadyOpen());
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    expect(isDialogOpen()).toBe(false);
  });

  it.each([
    ['another session', () => (mockSession = sessionFor('test-user', 'other-session'))],
    [
      'another client',
      () => (mockClient = createApiClient('http://api.test', { fetch: mockFetch })),
    ],
    [
      'other grants',
      () =>
        (mockWorkspace = { id: WORKSPACE_ID, permissions: [...ALL_PERMISSIONS, 'orders.read'] }),
    ],
  ])('a late 403 under %s than the one that asked is ignored', async (_name, changeAuth) => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    await closeAssistant();
    changeAuth();
    await view.rerender(host());
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pending', { isPending: true }],
    ['refetching', { isRefetching: true }],
    ['failed', { error: new Error('TEST-ONLY session refresh failure') }],
  ])(
    'preserves a same-actor denial through a %s missing session snapshot',
    async (_label, outage) => {
      mockFetch.mockResolvedValueOnce(refusal(403, 'forbidden'));
      const view = await render(host(), { wrapper: Wrapper });
      await openAssistant();
      await askForDraft();
      expect(await screen.findByRole('alert')).toBeOnTheScreen();
      mockSession = { ...sessionFor(), data: null, ...outage };
      await view.rerender(host());
      expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
      const notReadyOpen = retainPress('Assistant');
      await act(async () => notReadyOpen());
      expect(mockFetch).toHaveBeenCalledTimes(1);
      mockSession = sessionFor();
      await view.rerender(host());
      expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/i);
      expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    }
  );

  it('preserves a refusal while the workspace snapshot is absent and the same grants return', async () => {
    mockFetch.mockResolvedValueOnce(refusal(403, 'forbidden'));
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    mockWorkspace = null;
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
    mockWorkspace = { id: WORKSPACE_ID, permissions: ALL_PERMISSIONS };
    await view.rerender(host());
    expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/i);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('latches a late refusal while the last confirmed actor has no session snapshot', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    mockSession = { ...sessionFor(), data: null, isRefetching: true };
    await view.rerender(host());
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    mockSession = sessionFor();
    await view.rerender(host());
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('retires old refusal ownership on explicit settled logout before a new session', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    mockSession = { ...sessionFor(), data: null };
    await view.rerender(host());
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    mockSession = sessionFor('test-user', 'new-session-after-logout');
    await view.rerender(host());
    expect(screen.queryByRole('alert')).toBeNull();
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('fails closed while canonical membership proof is unavailable', async () => {
    mockProofAvailable = false;
    const view = await render(host(), { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeDisabled();
    await act(async () => retainPress('Assistant')());
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    mockProofAvailable = true;
    await view.rerender(host());
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
  });

  it('does not render an opening or request with a valid-shaped but retired canonical member proof', async () => {
    mockProofCurrent = false;
    const view = await render(host(), { wrapper: Wrapper });
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeDisabled();
    await act(async () => retainPress('Assistant')());
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    mockProofCurrent = true;
    await view.rerender(host());
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
  });

  it('hides a shown private draft and purges only its own mutation cache on live proof retirement without parent rerender', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const oldAsk = retainPress('Draft with assistant');
    await askForDraft();
    expect(await screen.findByDisplayValue(OLD_TEXT)).toBeOnTheScreen();
    const oldCopy = retainPress('Copy reply');
    expect(
      mockQueryClient
        .getMutationCache()
        .getAll()
        .some((entry) => entry.options.mutationKey?.[0] === 'ai-copilot')
    ).toBe(true);
    await act(async () => {
      mockProofCurrent = false;
      mockQueryClient.setQueryData(['synthetic-capability-notification'], true);
    });
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    expect(
      mockQueryClient
        .getMutationCache()
        .getAll()
        .some((entry) => entry.options.mutationKey?.[0] === 'ai-copilot')
    ).toBe(false);
    await act(async () => {
      await oldAsk();
      await oldCopy();
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('recovers after the canonical parent registration commits, without reading a proposal', async () => {
    mockProofCurrent = false;
    function Parent() {
      useLayoutEffect(() => {
        mockProofCurrent = true;
      }, []);
      return host();
    }
    await render(<Parent />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: 'Assistant' })).toBeEnabled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('retires member A draft and retained Ask/Copy on same-session A-B-A rebind', async () => {
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const oldAsk = retainPress('Draft with assistant');
    await askForDraft();
    expect(await screen.findByDisplayValue(OLD_TEXT)).toBeOnTheScreen();
    const oldCopy = retainPress('Copy reply');
    mockMemberId = MEMBER_B;
    await view.rerender(host());
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close assistant' })).toBeNull();
    await openAssistant();
    await act(async () => {
      await oldAsk();
      await oldCopy();
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockSetString).not.toHaveBeenCalled();
    mockMemberId = MEMBER_A;
    await view.rerender(host());
    await openAssistant();
    await act(async () => {
      await oldAsk();
      await oldCopy();
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockSetString).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue(OLD_TEXT)).toBeNull();
  });

  it('refuses retained Ask immediately when canonical proof is no longer current, before rerender', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const oldAsk = retainPress('Draft with assistant');
    mockProofCurrent = false;
    await act(async () => oldAsk());
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('ignores a late denial for member A once same-session member B is confirmed', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    mockMemberId = MEMBER_B;
    await view.rerender(host());
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    await openAssistant();
    expect(isDialogOpen()).toBe(true);
  });

  it('a late 403 after the host unmounted does nothing and does not throw', async () => {
    const pending = deferred<Response>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const view = await render(host(), { wrapper: Wrapper });
    await openAssistant();
    await askForDraft();
    await view.unmount();
    await act(async () => pending.resolve(refusal(403, 'forbidden')));
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('AiCopilotHost offline asking', () => {
  it('sends nothing while offline, says so, and sends nothing later when the device reconnects', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    onlineManager.setOnline(false);
    await askForDraft();
    expect(await screen.findByText(/You are offline, so nothing was requested/i)).toBeOnTheScreen();
    expect(mockFetch).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(REPLY_LABEL)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText(REPLY_LABEL)).toBeOnTheScreen();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a retained Ask pressed while offline does nothing and queues nothing', async () => {
    await render(host(), { wrapper: Wrapper });
    await openAssistant();
    const retainedAsk = retainPress('Draft with assistant');
    onlineManager.setOnline(false);
    await act(async () => {
      await retainedAsk();
    });
    await act(async () => onlineManager.setOnline(true));
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
