import {
  ApiError,
  createApiClient,
  listActorBoundTemplatePreview,
  type ActorBoundTemplatePreviewClient,
} from '@repo/api-client';
import {
  permissionsForRole,
  UserRole,
  WorkspaceRole,
  type TemplatePreviewResponse,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, useLayoutEffect, useSyncExternalStore, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import {
  TemplatePreviewOnlyChooser,
  type TemplatePreviewOpening,
  type TemplatePreviewPort,
} from '@/inbox/templateChooser/previewOnlyChooser';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

const uuid = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const actor = {
  workspaceId: uuid(1),
  userId: uuid(2),
  sessionId: uuid(3),
  memberId: uuid(4),
  conversationId: uuid(5),
};
const channel = { id: uuid(6), type: 'whatsapp' as const };
const permissions = permissionsForRole(WorkspaceRole.AGENT);
const page: TemplatePreviewResponse = {
  ...actor,
  permissions,
  channel: { ...channel, status: 'connected' },
  items: [
    {
      id: uuid(7),
      name: 'test_only_preview',
      language: 'en',
      revision: '2026-05-01T00:00:00.000Z',
      category: null,
      headerText: null,
      bodyText: 'Synthetic private template {{1}}',
      footerText: null,
      buttons: [],
      parameterCount: 1,
      sendable: true,
      unsupportedReason: null,
    },
  ],
  cursor: null,
  languages: ['en'],
  lastSyncedAt: null,
};
let mockActualClient = createApiClient('http://never-call.test', {
  fetch: jest.fn(async () => {
    throw new Error('Legacy transport forbidden');
  }),
});
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockActualClient,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectionProof: mockSelection.proof }),
}));
function fixture() {
  let session = {
    data: {
      user: { id: actor.userId, role: UserRole.USER, emailVerified: true },
      session: { id: actor.sessionId, userId: actor.userId },
    },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  const listeners = new Set<() => void>();
  const authority = createRootSessionAuthority({
    get: () => session,
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  mockSelection = createWorkspaceSelectionProof();
  const selection = mockSelection;
  const commit = () =>
    selection.commit(actor.workspaceId, [...permissions].sort().join(','), {
      client: mockActualClient,
      userId: actor.userId,
      sessionId: actor.sessionId,
    });
  commit();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  function newOpening() {
    const controller = new AbortController();
    const rootProof = authority.getSnapshot();
    const receipt = selection.proof.getSnapshot()!;
    const opening: TemplatePreviewOpening = Object.freeze({
      ...actor,
      rootProof,
      selection: receipt,
      client: mockActualClient,
      channel,
      permissions,
      signal: controller.signal,
      isCurrent: () =>
        !controller.signal.aborted &&
        authority.getSnapshot() === rootProof &&
        selection.proof.getSnapshot() === receipt,
    });
    return { opening, retire: () => controller.abort() };
  }
  function Wrapper({ children }: PropsWithChildren) {
    const root = useSyncExternalStore(
      authority.subscribe,
      authority.getSnapshot,
      authority.getServerSnapshot
    );
    return (
      <RootSessionDispatchProvider
        proof={root.access ? root : undefined}
        isCurrent={(proof) => authority.getSnapshot() === proof && proof.access !== undefined}
      >
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ThemeModeProvider>
      </RootSessionDispatchProvider>
    );
  }
  return {
    Wrapper,
    newOpening,
    queryClient,
    selectionABA: () => {
      selection.retire();
      commit();
    },
    rootABA: () => {
      session = { ...session, isRefetching: true };
      listeners.forEach((f) => f());
      session = { ...session, isRefetching: false };
      listeners.forEach((f) => f());
    },
  };
}
function port(): TemplatePreviewPort & { read: jest.Mock } {
  return { read: jest.fn(async () => page) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const row = { name: 'test_only_preview, en' };
const open = (opening: TemplatePreviewOpening, reader: TemplatePreviewPort) => (
  <TemplatePreviewOnlyChooser enabled isOpen opening={opening} port={reader} onClose={jest.fn()} />
);
async function pick() {
  await fireEvent.press(await screen.findByRole('button', row));
  expect(await screen.findByRole('header', { name: 'test_only_preview' })).toBeOnTheScreen();
}
beforeEach(() => {
  mockActualClient = createApiClient('http://never-call.test', {
    fetch: jest.fn(async () => {
      throw new Error('Legacy transport forbidden');
    }),
  });
  Dimensions.set({
    window: { width: 1280, height: 900, scale: 1, fontScale: 1 },
    screen: { width: 1280, height: 900, scale: 1, fontScale: 1 },
  });
});

describe('staged actual Template Preview adapter', () => {
  it('is hard off and has no default transport, no legacy GET', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    const view = await render(
      <TemplatePreviewOnlyChooser isOpen opening={opening} port={reader} onClose={jest.fn()} />,
      { wrapper: f.Wrapper }
    );
    expect(reader.read).not.toHaveBeenCalled();
    await view.rerender(
      <TemplatePreviewOnlyChooser enabled isOpen opening={opening} onClose={jest.fn()} />
    );
    expect(reader.read).not.toHaveBeenCalled();
    expect(screen.queryByText('Approved templates')).toBeNull();
  });
  it('renders actual template preview only from exact root, selection and port attestation; no use/send/insert control', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    await render(open(opening, reader), { wrapper: f.Wrapper });
    await pick();
    expect(screen.getByText('Synthetic private template {{1}}')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Use this template' })).toBeNull();
    expect(screen.queryByRole('button', { name: /send|insert/i })).toBeNull();
    expect(reader.read).toHaveBeenCalledWith(
      opening,
      expect.objectContaining({ limit: 25 }),
      expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) })
    );
  });
  it('refuses foreign/misrouted actor response before preview', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    reader.read.mockResolvedValue({ ...page, memberId: uuid(8) });
    await render(open(opening, reader), { wrapper: f.Wrapper });
    expect(await screen.findByText('Could not load approved templates.')).toBeOnTheScreen();
    expect(screen.queryByText('Synthetic private template {{1}}')).toBeNull();
  });
  it.each(['root', 'selection', 'host'] as const)(
    'retires private preview on exact %s opening loss, including ABA',
    async (kind) => {
      const f = fixture();
      const { opening, retire } = f.newOpening();
      const reader = port();
      await render(open(opening, reader), { wrapper: f.Wrapper });
      await pick();
      await act(async () => {
        if (kind === 'root') f.rootABA();
        if (kind === 'selection') f.selectionABA();
        if (kind === 'host') retire();
      });
      await waitFor(() =>
        expect(screen.queryByText('Synthetic private template {{1}}')).toBeNull()
      );
      expect(reader.read).toHaveBeenCalledTimes(1);
    }
  );
  it('actual StrictMode replays effects and reads from a fresh committed lifetime', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    let setups = 0,
      cleanups = 0;
    function Probe() {
      useLayoutEffect(() => {
        setups++;
        return () => {
          cleanups++;
        };
      }, []);
      return null;
    }
    const BaseWrapper = f.Wrapper;
    await render(
      <StrictMode>
        <BaseWrapper>
          <Probe />
          {open(opening, reader)}
        </BaseWrapper>
      </StrictMode>
    );
    await pick();
    expect(setups).toBe(2);
    expect(cleanups).toBe(1);
    expect(reader.read).toHaveBeenCalled();
    expect(reader.read.mock.calls.at(-1)?.[2].signal.aborted).toBe(false);
  });
  it('late concrete refusal from retired same-opening port clears fresh preview', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const old = port();
    const hold = deferred<TemplatePreviewResponse>();
    old.read.mockReturnValue(hold.promise);
    const view = await render(open(opening, old), { wrapper: f.Wrapper });
    await waitFor(() => expect(old.read).toHaveBeenCalled());
    const fresh = port();
    await view.rerender(open(opening, fresh));
    await pick();
    await act(async () => {
      hold.reject(new ApiError(403, 'forbidden', 'private old response'));
    });
    expect(
      await screen.findByText('You do not have permission to view templates.')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Synthetic private template {{1}}')).toBeNull();
  });
  it('old refusal cannot retire a different immutable opening', async () => {
    const f = fixture();
    const oldOpening = f.newOpening();
    const old = port();
    const hold = deferred<TemplatePreviewResponse>();
    old.read.mockReturnValue(hold.promise);
    const view = await render(open(oldOpening.opening, old), { wrapper: f.Wrapper });
    await waitFor(() => expect(old.read).toHaveBeenCalled());
    await act(async () => oldOpening.retire());
    const next = f.newOpening();
    const fresh = port();
    await view.rerender(open(next.opening, fresh));
    await pick();
    await act(async () => {
      hold.reject(new ApiError(401, 'unauthorized', 'retired'));
    });
    expect(screen.getByText('Synthetic private template {{1}}')).toBeOnTheScreen();
  });
  it('retains no old row callback across a same-opening filter replacement', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    await render(open(opening, reader), { wrapper: f.Wrapper });
    const oldRow = await screen.findByRole('button', row);
    const click = oldRow.props.onClick as (event: object) => void;
    await fireEvent.changeText(screen.getByLabelText('Search approved templates'), 'new filter');
    await screen.findByRole('button', row);
    await act(async () =>
      click({ preventDefault: jest.fn(), stopPropagation: jest.fn(), nativeEvent: {} })
    );
    expect(screen.queryByRole('header', { name: 'test_only_preview' })).toBeNull();
    await pick();
  });
  it('keeps Instagram preview unsupported and performs no read', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    const unsupported = Object.freeze({
      ...opening,
      channel: { ...opening.channel, type: 'instagram' as const },
    });
    await render(open(unsupported, reader), { wrapper: f.Wrapper });
    expect(
      screen.getByText('Approved templates are only available for WhatsApp conversations.')
    ).toBeOnTheScreen();
    expect(reader.read).not.toHaveBeenCalled();
  });
  it('purges private filter metadata and uses only a neutral inactive key after refusal', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    await render(open(opening, reader), { wrapper: f.Wrapper });
    await screen.findByRole('button', row);
    reader.read.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'private fixture'));
    await fireEvent.changeText(
      screen.getByLabelText('Search approved templates'),
      'seller-private-filter-text'
    );
    expect(
      await screen.findByText('You do not have permission to view templates.')
    ).toBeOnTheScreen();
    const keys = f.queryClient
      .getQueryCache()
      .getAll()
      .map((entry) => entry.queryKey);
    expect(JSON.stringify(keys)).not.toContain('seller-private-filter-text');
    expect(keys).not.toEqual(
      expect.arrayContaining([expect.arrayContaining(['actor-bound-template-preview'])])
    );
    expect(keys).toContainEqual(['actor-bound-template-preview-inactive']);
  });
  it('retires held native credentials on filter ABA, and a retained change cannot revive the old filter', async () => {
    const cookies: ReturnType<typeof deferred<string>>[] = [];
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(page)
    );
    mockActualClient = createApiClient('http://api.test', {
      auth: {
        usesBrowserCookies: false,
        getCookie: () => {
          const hold = deferred<string>();
          cookies.push(hold);
          return hold.promise;
        },
      },
      fetch: fetcher,
    });
    const f = fixture();
    const { opening } = f.newOpening();
    // The isolated test composes only the strict endpoint into the same runtime Hono proxy.
    // Production AppType gains this type only when that separately reviewed mount is added.
    const reader: TemplatePreviewPort = {
      read: (captured, filters, request) =>
        listActorBoundTemplatePreview(
          {
            client: captured.client as unknown as ActorBoundTemplatePreviewClient,
            workspaceId: captured.workspaceId,
            userId: captured.userId,
            sessionId: captured.sessionId,
            memberId: captured.memberId,
            conversationId: captured.conversationId,
            channelId: captured.channel.id,
            permissions: captured.permissions,
            isCurrent: request.isCurrent,
          },
          filters,
          request.signal
        ),
    };
    await render(open(opening, reader), { wrapper: f.Wrapper });
    await waitFor(() => expect(cookies).toHaveLength(1));
    await fireEvent.changeText(screen.getByLabelText('Search approved templates'), 'A-private');
    await waitFor(() => expect(cookies).toHaveLength(2));
    const retiredChange = screen.getByLabelText('Search approved templates').props.onChangeText as (
      value: string
    ) => void;
    await act(async () => {
      retiredChange('B-private');
      retiredChange('A-private');
    });
    await waitFor(() => expect(cookies).toHaveLength(3));
    expect(screen.getByLabelText('Search approved templates').props.value).toBe('B-private');
    await fireEvent.changeText(screen.getByLabelText('Search approved templates'), 'A-private');
    await waitFor(() => expect(cookies).toHaveLength(4));
    await act(async () => {
      retiredChange('retired-callback');
      cookies.forEach((hold) => hold.resolve('fixture=only'));
    });
    await screen.findByRole('button', row);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ q: 'A-private' });
    expect(screen.getByLabelText('Search approved templates').props.value).toBe('A-private');
  });
  it('retired retry callback cannot start another read in the replacement lease', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    reader.read.mockRejectedValueOnce(new Error('transient'));
    await render(open(opening, reader), { wrapper: f.Wrapper });
    const oldRetry = await screen.findByRole('button', { name: 'Try again' });
    const click = oldRetry.props.onClick as (event: object) => void;
    const event = { preventDefault: jest.fn(), stopPropagation: jest.fn(), nativeEvent: {} };
    await act(async () => {
      click(event);
      click(event);
    });
    await screen.findByRole('button', row);
    expect(reader.read).toHaveBeenCalledTimes(2);
    await act(async () => click(event));
    expect(reader.read).toHaveBeenCalledTimes(2);
  });
  it('no stale preview survives a failed refetch or same-answer replacement', async () => {
    const f = fixture();
    const { opening } = f.newOpening();
    const reader = port();
    await render(open(opening, reader), { wrapper: f.Wrapper });
    await pick();
    reader.read.mockRejectedValueOnce(new Error('transient'));
    await act(async () => {
      await f.queryClient.invalidateQueries({ queryKey: ['actor-bound-template-preview'] });
    });
    expect(await screen.findByText('Could not load approved templates.')).toBeOnTheScreen();
    expect(screen.queryByText('Synthetic private template {{1}}')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', row)).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'test_only_preview' })).toBeNull();
    await pick();
    await act(async () => {
      await f.queryClient.invalidateQueries({ queryKey: ['actor-bound-template-preview'] });
    });
    expect(await screen.findByRole('button', row)).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'test_only_preview' })).toBeNull();
  });
});
