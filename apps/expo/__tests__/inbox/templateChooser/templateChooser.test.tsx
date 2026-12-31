import { createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { TemplateChooser, type TemplateChooserProps } from '@/inbox/templateChooser';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '55555555-5555-4555-8555-555555555555';
const CHANNEL = '22222222-2222-4222-8222-222222222222';
const OTHER_CHANNEL = '33333333-3333-4333-8333-333333333333';
const ID_ONE = '44444444-4444-4444-8444-444444444444';
const ID_TWO = '66666666-6666-4666-8666-666666666666';

type Row = ReturnType<typeof template>;

// A synthetic approved template; every field can be overridden per test.
function template(overrides: Record<string, unknown> = {}) {
  return {
    id: ID_ONE,
    name: 'test_only_order_update',
    language: 'en',
    revision: '2026-05-01T10:00:00.000Z',
    category: 'UTILITY',
    headerText: 'Order {{1}}',
    bodyText: 'Hi {{2}}, your order shipped.',
    footerText: 'Thanks',
    buttons: [{ type: 'QUICK_REPLY', text: 'Track order' }],
    parameterCount: 2,
    sendable: true,
    unsupportedReason: null,
    ...overrides,
  };
}

// The synthetic API behind the real transport: tenant data plus per-test failure and delay switches.
const server = {
  channels: new Map<string, { status: string }>(),
  templates: new Map<string, Row[]>(),
  lastSyncedAt: null as string | null,
  requests: [] as URL[],
  inits: [] as (RequestInit | undefined)[],
  refuse: undefined as ((url: URL) => Response | undefined) | undefined,
  delay: undefined as ((url: URL) => Promise<void> | undefined) | undefined,
  wrongChannel: false,
};

// Build the error envelope the real server returns.
function failure(status: number, code: string) {
  return Response.json({ error: { code, message: 'Test failure' } }, { status });
}

// Answer a list request the way the real endpoint does: scoped, filtered, paged by a plain offset cursor.
async function serve(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  server.requests.push(url);
  server.inits.push(init);
  await server.delay?.(url);
  const refused = server.refuse?.(url);
  if (refused) return refused;
  const channelId = url.pathname.split('/')[6]!;
  const channel = server.channels.get(channelId);
  if (!channel) return failure(404, 'channel_not_found');
  const all = server.templates.get(channelId) ?? [];
  const { searchParams } = url;
  const q = searchParams.get('q')?.toLowerCase();
  const rows = all.filter(
    (row) =>
      (!searchParams.get('name') || row.name === searchParams.get('name')) &&
      (!searchParams.get('language') || row.language === searchParams.get('language')) &&
      (!q || row.name.toLowerCase().includes(q) || row.bodyText?.toLowerCase().includes(q))
  );
  const start = Number(searchParams.get('cursor')?.slice(1) ?? 0);
  const limit = Number(searchParams.get('limit') ?? 50);
  const end = start + limit;
  return Response.json({
    channel: {
      id: server.wrongChannel ? OTHER_CHANNEL : channelId,
      type: 'whatsapp',
      status: channel.status,
    },
    items: rows.slice(start, end),
    cursor: end < rows.length ? `c${end}` : null,
    languages: [...new Set(all.map((row) => row.language))].sort(),
    lastSyncedAt: server.lastSyncedAt,
  });
}

// The session and workspace the app would provide; tests change them and rerender.
const mockSession = { value: undefined as unknown };
const mockWorkspace = { value: undefined as unknown };
// Build the session object the auth client returns for a signed-in user.
function signedIn(
  userId = 'test-user',
  sessionId = 'session-1',
  extra: Record<string, unknown> = {}
) {
  return {
    data: { user: { id: userId }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
    error: null,
    ...extra,
  };
}
// Build the workspace context value for the selected business.
function selected(id = WORKSPACE, permissions: string[] = ['inbox.read'], ready = true) {
  return { selectedWorkspace: { id, permissions }, isSelectionReady: ready };
}
jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: () => mockSession.value },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => mockWorkspace.value,
}));

// One real typed transport over the synthetic API; a test may swap it to model a replaced client.
let mockTransport = createApiClient('http://api.test', { fetch: serve });
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockTransport,
}));

let queryClient: QueryClient;
// Provide a fresh query cache per test so no result leaks between tests.
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retryDelay: 0, gcTime: Infinity } },
      })
  );
  useEffect(() => {
    queryClient = client;
    return () => client.clear();
  }, [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

const TARGET = {
  consumerId: 'composer-1',
  conversationId: 'conversation-1',
  openingId: 'opening-1',
};

// Props for an open chooser on a WhatsApp channel unless a test overrides them.
function chooser(overrides: Partial<TemplateChooserProps> = {}): TemplateChooserProps {
  return {
    isOpen: true,
    onClose: jest.fn(),
    channel: { id: CHANNEL, type: 'whatsapp' },
    target: TARGET,
    onSelect: jest.fn(),
    ...overrides,
  };
}

// Set the window width the modal reads to choose between dialog and full screen.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Keep the press handler a rendered button holds, so a test can call it later as a stale closure would.
function retainPress(element: { props: Record<string, unknown> }) {
  const click = element.props.onClick as (event: object) => void;
  return () => click({ preventDefault: jest.fn(), stopPropagation: jest.fn(), nativeEvent: {} });
}

const ROW = 'test_only_order_update, en';
const USE = { name: 'Use this template' };

// Open the chooser, wait for the list, pick the default template and wait for its preview.
async function openPreview(props = chooser()) {
  const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: ROW }));
  expect(screen.getByRole('button', USE)).toBeOnTheScreen();
  return { view, props };
}

// Make the query cache refetch everything the chooser loaded.
async function refetchChooser() {
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['inbox-template-chooser'] });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  setWindowWidth(1280);
  server.channels = new Map([
    [CHANNEL, { status: 'connected' }],
    [OTHER_CHANNEL, { status: 'connected' }],
  ]);
  server.templates = new Map([
    [CHANNEL, [template()]],
    [OTHER_CHANNEL, [template({ id: ID_TWO, name: 'test_only_other' })]],
  ]);
  server.lastSyncedAt = null;
  server.requests = [];
  server.inits = [];
  server.refuse = undefined;
  server.delay = undefined;
  server.wrongChannel = false;
  mockTransport = createApiClient('http://api.test', { fetch: serve });
  mockSession.value = signedIn();
  mockWorkspace.value = selected();
});

describe('TemplateChooser listing and preview', () => {
  it('reads through the real transport and hands back identity only after a fresh check', async () => {
    const { props } = await openPreview();
    expect(screen.getByText('Order {{1}}')).toBeOnTheScreen();
    expect(screen.getByText('Hi {{2}}, your order shipped.')).toBeOnTheScreen();
    expect(screen.getByText('Thanks')).toBeOnTheScreen();
    expect(screen.getByText('Track order')).toBeOnTheScreen();
    expect(screen.getByText('en · UTILITY · 2 variables')).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.pathname).toBe(
      `/api/workspaces/${WORKSPACE}/inbox/channels/${CHANNEL}/templates`
    );
    expect(server.inits[0]).toMatchObject({ method: 'GET', cache: 'no-store' });
    await fireEvent.press(screen.getByRole('button', USE));
    await waitFor(() => expect(props.onSelect).toHaveBeenCalledTimes(1));
    expect(props.onSelect).toHaveBeenCalledWith(
      { channelId: CHANNEL, name: 'test_only_order_update', language: 'en' },
      TARGET
    );
    const check = server.requests.at(-1)!;
    expect(Object.fromEntries(check.searchParams)).toEqual({
      name: 'test_only_order_update',
      language: 'en',
      limit: '1',
    });
    expect(props.onClose).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to templates' }));
    expect(await screen.findByLabelText('Search approved templates')).toBeOnTheScreen();
  });

  it('renders nothing and loads nothing while closed', async () => {
    await render(<TemplateChooser {...chooser({ isOpen: false })} />, { wrapper: Wrapper });
    expect(screen.queryByText('Approved templates')).toBeNull();
    expect(server.requests).toHaveLength(0);
  });

  it('works as a centred dialog on a wide screen', async () => {
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(screen.getByLabelText('Approved templates').props.className).toContain('max-w-2xl');
  });

  it('uses the full-screen layout on a narrow screen', async () => {
    setWindowWidth(390);
    await render(<TemplateChooser {...chooser({ topInset: 40, bottomInset: 20 })} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    const dialog = screen.getByLabelText('Approved templates');
    expect(dialog.props.className).toContain('flex-1 w-full');
    expect(dialog.props.style).toEqual({ paddingTop: 40, paddingBottom: 20 });
  });

  it('sends the trimmed search after typing settles and the selected language', async () => {
    server.templates.set(CHANNEL, [
      template(),
      template({ id: ID_TWO, name: 'test_only_hindi', language: 'hi' }),
    ]);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: ROW });
    await fireEvent.changeText(screen.getByLabelText('Search approved templates'), '  order%  ');
    await waitFor(() => expect(server.requests.at(-1)!.searchParams.get('q')).toBe('order%'));
    await fireEvent.press(await screen.findByRole('button', { name: 'hi' }));
    await waitFor(() => expect(server.requests.at(-1)!.searchParams.get('language')).toBe('hi'));
    expect(server.requests.every((url) => url.searchParams.get('limit') === '25')).toBe(true);
  });

  it('keeps the language choices visible while a filtered list loads', async () => {
    server.templates.set(CHANNEL, [
      template(),
      template({ id: ID_TWO, name: 'test_only_hindi', language: 'hi' }),
    ]);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: ROW });
    server.delay = () => new Promise(() => undefined);
    await fireEvent.press(screen.getByRole('button', { name: 'hi' }));
    expect(screen.getByRole('button', { name: 'hi' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'All languages' })).toBeOnTheScreen();
    expect(
      screen.getByRole('progressbar', { name: 'Loading approved templates' })
    ).toBeOnTheScreen();
  });

  it('pages with the server cursor', async () => {
    server.templates.set(
      CHANNEL,
      Array.from({ length: 26 }, (_, index) =>
        template({
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          name: `test_only_${String(index).padStart(2, '0')}`,
        })
      )
    );
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('button', { name: 'test_only_25, en' })).toBeOnTheScreen();
    expect(server.requests[1]!.searchParams.get('cursor')).toBe('c25');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('says honestly when the channel has no approved templates', async () => {
    server.templates.set(CHANNEL, []);
    server.lastSyncedAt = '2026-05-01T10:00:00.000Z';
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByText('No approved templates')).toBeOnTheScreen();
    expect(screen.getByText(/Only templates approved by WhatsApp/)).toBeOnTheScreen();
    expect(screen.getByText(/Last synced/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('distinguishes no match from no templates and clears the filters', async () => {
    server.templates.set(CHANNEL, [
      template(),
      template({ id: ID_TWO, name: 'test_only_hindi', language: 'hi' }),
    ]);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: ROW });
    await fireEvent.changeText(screen.getByLabelText('Search approved templates'), 'zzz-no-match');
    expect(await screen.findByText('No approved templates match')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
  });

  it.each([
    ['expired', /reply window has closed/],
    ['closing_soon', /closing soon/],
  ] as const)('explains a %s reply window', async (windowState, pattern) => {
    await render(<TemplateChooser {...chooser({ windowState })} />, { wrapper: Wrapper });
    expect(await screen.findByText(pattern)).toBeOnTheScreen();
  });

  it('shows no window notice while the window is open', async () => {
    await render(<TemplateChooser {...chooser({ windowState: 'open' })} />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: ROW });
    expect(screen.queryByText(/reply window/)).toBeNull();
  });

  it('offers nothing for Instagram and never calls the API', async () => {
    const props = chooser({ channel: { id: CHANNEL, type: 'instagram' }, windowState: 'expired' });
    await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Approved templates are only available for WhatsApp conversations.')
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText('Search approved templates')).toBeNull();
    expect(server.requests).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks the handoff when the channel is not connected', async () => {
    server.channels.set(CHANNEL, { status: 'disconnected' });
    const props = chooser();
    await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    expect(await screen.findByText(/not connected/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: ROW }));
    const use = screen.getByRole('button', USE);
    expect(use).toBeDisabled();
    await fireEvent.press(use);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(1);
  });

  it('shows why a template the send rules reject cannot be used', async () => {
    server.templates.set(CHANNEL, [
      template({
        name: 'test_only_media',
        sendable: false,
        unsupportedReason: 'unsupported_header',
        headerText: null,
      }),
    ]);
    const props = chooser();
    await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    await fireEvent.press(
      await screen.findByRole('button', { name: 'test_only_media, en, Not available to use yet' })
    );
    expect(screen.getByText(/media header/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', USE));
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(1);
  });

  it('shows a server failure with a retry and never as data', async () => {
    server.refuse = () => failure(500, 'internal_error');
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByText('Could not load approved templates.')).toBeOnTheScreen();
    expect(server.requests).toHaveLength(3);
    server.refuse = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
  });

  it('treats a reply for another channel as an error, never as that channel list', async () => {
    server.wrongChannel = true;
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByText('Could not load approved templates.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: ROW })).toBeNull();
  });
});

describe('TemplateChooser identity, readiness and refusal', () => {
  it.each([
    [
      'session pending',
      () => (mockSession.value = signedIn('test-user', 'session-1', { isPending: true })),
    ],
    [
      'session refreshing',
      () => (mockSession.value = signedIn('test-user', 'session-1', { isRefetching: true })),
    ],
    [
      'session error',
      () => (mockSession.value = signedIn('test-user', 'session-1', { error: new Error('x') })),
    ],
    [
      'no session',
      () =>
        (mockSession.value = { data: null, isPending: false, isRefetching: false, error: null }),
    ],
    [
      'mismatched session user',
      () =>
        (mockSession.value = {
          ...signedIn(),
          data: { user: { id: 'a' }, session: { id: 's', userId: 'b' } },
        }),
    ],
    [
      'selection not ready',
      () => (mockWorkspace.value = selected(WORKSPACE, ['inbox.read'], false)),
    ],
    [
      'no selected workspace',
      () => (mockWorkspace.value = { selectedWorkspace: undefined, isSelectionReady: true }),
    ],
  ])('shows no data and makes no request while %s', async (_name, makeUnready) => {
    makeUnready();
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByText('Checking your access to templates')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Search approved templates')).toBeNull();
    expect(server.requests).toHaveLength(0);
  });

  it('loads once the session and workspace become ready', async () => {
    mockSession.value = signedIn('test-user', 'session-1', { isPending: true });
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    expect(server.requests).toHaveLength(0);
    mockSession.value = signedIn();
    await view.rerender(<TemplateChooser {...props} />);
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
  });

  it('asks for no template without the inbox.read permission', async () => {
    mockWorkspace.value = selected(WORKSPACE, ['orders.read']);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('You do not have access to templates in this workspace.')
    ).toBeOnTheScreen();
    expect(server.requests).toHaveLength(0);
  });

  it('drops the preview and every cached template when readiness is lost, and starts clean when it returns', async () => {
    const { view, props } = await openPreview();
    const retained = retainPress(screen.getByRole('button', USE));
    mockSession.value = signedIn('test-user', 'session-1', { isRefetching: true });
    await view.rerender(<TemplateChooser {...props} />);
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
    expect(screen.getByText('Checking your access to templates')).toBeOnTheScreen();
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ['inbox-template-chooser'] })
    ).toHaveLength(0);
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(server.requests).toHaveLength(before);
    mockSession.value = signedIn();
    await view.rerender(<TemplateChooser {...props} />);
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it.each([
    ['session', () => (mockSession.value = signedIn('test-user', 'session-2'))],
    ['user', () => (mockSession.value = signedIn('someone-else', 'session-1'))],
    ['workspace', () => (mockWorkspace.value = selected(OTHER_WORKSPACE))],
    [
      'permissions',
      () => (mockWorkspace.value = selected(WORKSPACE, ['inbox.read', 'inbox.reply'])),
    ],
    ['transport', () => (mockTransport = createApiClient('http://api.test', { fetch: serve }))],
  ])(
    'drops a preview, a draft search and a retained handler when the %s changes',
    async (_name, change) => {
      const { view, props } = await openPreview();
      await fireEvent.press(screen.getByRole('button', { name: 'Back to templates' }));
      await fireEvent.changeText(screen.getByLabelText('Search approved templates'), 'order');
      await waitFor(() => expect(server.requests.at(-1)!.searchParams.get('q')).toBe('order'));
      await fireEvent.press(await screen.findByRole('button', { name: ROW }));
      const retained = retainPress(screen.getByRole('button', USE));
      change();
      await view.rerender(<TemplateChooser {...props} />);
      expect(screen.queryByRole('button', USE)).toBeNull();
      expect(await screen.findByLabelText('Search approved templates')).toHaveProp('value', '');
      const before = server.requests.length;
      await act(async () => {
        retained();
      });
      expect(server.requests).toHaveLength(before);
      expect(props.onSelect).not.toHaveBeenCalled();
    }
  );

  it('never shows a previous channel after the scope changes while a request is in flight', async () => {
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.pathname.includes(CHANNEL)
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    await view.rerender(
      <TemplateChooser {...props} channel={{ id: OTHER_CHANNEL, type: 'whatsapp' }} />
    );
    expect(await screen.findByRole('button', { name: 'test_only_other, en' })).toBeOnTheScreen();
    await act(async () => {
      release();
    });
    expect(screen.queryByRole('button', { name: ROW })).toBeNull();
    expect(screen.getByRole('button', { name: 'test_only_other, en' })).toBeOnTheScreen();
  });

  it.each([
    [401, 'unauthorized', 'Sign in again to view templates.'],
    [403, 'forbidden', 'You do not have permission to view templates.'],
    [404, 'channel_not_found', 'This channel is no longer available.'],
    [404, 'workspace_not_found', 'You do not have access to templates in this workspace.'],
  ])('latches a %s %s refusal, shows no data and never retries', async (status, code, message) => {
    server.refuse = () => failure(status, code);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    expect(await screen.findByText(message)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Search approved templates')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(server.requests).toHaveLength(1);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ['inbox-template-chooser'] })
    ).toHaveLength(0);
  });

  it('keeps a refusal latched across a session refresh for the same identity and clears it for a new one', async () => {
    server.refuse = () => failure(403, 'forbidden');
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    await screen.findByText('You do not have permission to view templates.');
    server.refuse = undefined;
    mockSession.value = signedIn('test-user', 'session-1', { isRefetching: true });
    await view.rerender(<TemplateChooser {...props} />);
    mockSession.value = signedIn();
    await view.rerender(<TemplateChooser {...props} />);
    expect(screen.getByText('You do not have permission to view templates.')).toBeOnTheScreen();
    expect(server.requests).toHaveLength(1);
    mockSession.value = signedIn('test-user', 'session-2');
    await view.rerender(<TemplateChooser {...props} />);
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
  });

  it('latches a refusal that arrives for a filter the user already left', async () => {
    server.templates.set(CHANNEL, [
      template(),
      template({ id: ID_TWO, name: 'test_only_hindi', language: 'hi' }),
    ]);
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: ROW });
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('language') === 'hi'
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    server.refuse = (url) =>
      url.searchParams.get('language') === 'hi' ? failure(403, 'forbidden') : undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'hi' }));
    await fireEvent.press(screen.getByRole('button', { name: 'All languages' }));
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    await act(async () => {
      release();
    });
    expect(
      await screen.findByText('You do not have permission to view templates.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: ROW })).toBeNull();
  });
});

describe('TemplateChooser keeps the preview honest', () => {
  it('hides the preview and the language choices when a refetch fails', async () => {
    server.templates.set(CHANNEL, [
      template(),
      template({ id: ID_TWO, name: 'test_only_hindi', language: 'hi' }),
    ]);
    const props = chooser();
    await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: ROW }));
    server.refuse = () => failure(500, 'internal_error');
    await refetchChooser();
    expect(await screen.findByText('Could not load approved templates.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'All languages' })).toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('removes a template that is no longer approved instead of leaving its preview', async () => {
    const { props } = await openPreview();
    server.templates.set(CHANNEL, [
      template({ id: ID_TWO, name: 'test_only_second', bodyText: 'Second body' }),
    ]);
    await refetchChooser();
    expect(await screen.findByText(/no longer approved/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
    expect(await screen.findByRole('button', { name: 'test_only_second, en' })).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('shows the live template and says so when it changed after it was picked', async () => {
    await openPreview();
    server.templates.set(CHANNEL, [
      template({ revision: '2026-05-02T10:00:00.000Z', bodyText: 'New wording {{1}}' }),
    ]);
    await refetchChooser();
    expect(await screen.findByText('New wording {{1}}')).toBeOnTheScreen();
    expect(screen.getByText(/template changed/)).toBeOnTheScreen();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
  });
});

describe('TemplateChooser handoff verification', () => {
  it('refuses a template de-approved since the list was read, without a send or a handoff', async () => {
    const { props } = await openPreview();
    server.templates.set(CHANNEL, []);
    await fireEvent.press(screen.getByRole('button', USE));
    expect(await screen.findByText(/no longer approved/)).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', USE)).toBeNull();
  });

  it('refuses a template whose content changed since it was previewed', async () => {
    const { props } = await openPreview();
    server.templates.set(CHANNEL, [template({ revision: '2026-05-03T10:00:00.000Z' })]);
    await fireEvent.press(screen.getByRole('button', USE));
    expect(await screen.findByText(/template changed/)).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('refuses when the channel disconnected since the list was read', async () => {
    const { props } = await openPreview();
    server.channels.set(CHANNEL, { status: 'disconnected' });
    await fireEvent.press(screen.getByRole('button', USE));
    expect((await screen.findAllByText(/not connected/)).length).toBeGreaterThan(0);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('refuses a template that stopped being sendable', async () => {
    const { props } = await openPreview();
    server.templates.set(CHANNEL, [
      template({ sendable: false, unsupportedReason: 'unsupported_content' }),
    ]);
    await fireEvent.press(screen.getByRole('button', USE));
    expect((await screen.findAllByText(/cannot send yet/)).length).toBeGreaterThan(0);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('latches a refusal returned by the check and hands nothing over', async () => {
    const { props } = await openPreview();
    server.refuse = (url) => (url.searchParams.get('name') ? failure(403, 'forbidden') : undefined);
    await fireEvent.press(screen.getByRole('button', USE));
    expect(
      await screen.findByText('You do not have permission to view templates.')
    ).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
  });

  it('reports a failed check without handing anything over', async () => {
    const { props } = await openPreview();
    server.refuse = (url) =>
      url.searchParams.get('name') ? failure(500, 'internal_error') : undefined;
    await fireEvent.press(screen.getByRole('button', USE));
    expect(
      await screen.findByText('Could not confirm this template. Try again.')
    ).toBeOnTheScreen();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('button', USE)).toBeOnTheScreen();
  });

  it('hands nothing over when the identity changes while the check is in flight', async () => {
    const { view, props } = await openPreview();
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('name')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    await fireEvent.press(screen.getByRole('button', USE));
    mockSession.value = signedIn('test-user', 'session-2');
    await view.rerender(<TemplateChooser {...props} />);
    await act(async () => {
      release();
    });
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('hands nothing over when the user leaves the preview while the check is in flight', async () => {
    const { props } = await openPreview();
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('name')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    await fireEvent.press(screen.getByRole('button', USE));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to templates' }));
    await act(async () => {
      release();
    });
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('hands nothing over when a list refetch fails while the check is in flight', async () => {
    const { props } = await openPreview();
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('name')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    await fireEvent.press(screen.getByRole('button', USE));
    server.refuse = (url) =>
      url.searchParams.get('name') ? undefined : failure(500, 'internal_error');
    await refetchChooser();
    await waitFor(() => expect(screen.queryByRole('button', USE)).toBeNull());
    server.refuse = undefined;
    await act(async () => {
      release();
    });
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
  });

  it('hands nothing over when the template is de-approved while the check is in flight', async () => {
    const { props } = await openPreview();
    const approved = server.templates.get(CHANNEL);
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('name')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    await fireEvent.press(screen.getByRole('button', USE));
    server.templates.set(CHANNEL, []);
    await refetchChooser();
    await waitFor(() => expect(screen.queryByRole('button', USE)).toBeNull());
    server.templates.set(CHANNEL, approved ?? []);
    await act(async () => {
      release();
    });
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(screen.queryByText('Hi {{2}}, your order shipped.')).toBeNull();
  });

  it('hands nothing over after the dialog closes, even from a retained handler', async () => {
    const { view, props } = await openPreview();
    const retained = retainPress(screen.getByRole('button', USE));
    await view.rerender(<TemplateChooser {...props} isOpen={false} />);
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('reaches the server check from a retained handler while its visit is still current', async () => {
    const { props } = await openPreview();
    const retained = retainPress(screen.getByRole('button', USE));
    await act(async () => {
      retained();
    });
    await waitFor(() => expect(props.onSelect).toHaveBeenCalledTimes(1));
    expect(server.requests.filter((url) => url.searchParams.get('name'))).toHaveLength(1);
  });

  it('checks once for a repeated press', async () => {
    const { props } = await openPreview();
    let release: () => void = () => undefined;
    server.delay = (url) =>
      url.searchParams.get('name')
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : undefined;
    const use = screen.getByRole('button', USE);
    await fireEvent.press(use);
    await fireEvent.press(use);
    await act(async () => {
      release();
    });
    await waitFor(() => expect(props.onSelect).toHaveBeenCalledTimes(1));
    expect(server.requests.filter((url) => url.searchParams.get('name'))).toHaveLength(1);
  });
});

// Make the next exact-template check wait until the returned function releases it.
function holdNextCheck() {
  let release: () => void = () => undefined;
  server.delay = (url) =>
    url.searchParams.get('name')
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : undefined;
  return async () => {
    server.delay = undefined;
    await act(async () => {
      release();
    });
  };
}

// Give the channel enough templates for a second page.
function seedTwoPages() {
  server.templates.set(
    CHANNEL,
    Array.from({ length: 26 }, (_, index) =>
      template({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        name: `test_only_${String(index).padStart(2, '0')}`,
      })
    )
  );
}

describe('TemplateChooser opening identity and live callback', () => {
  it.each([
    ['consumerId', 'composer-2'],
    ['conversationId', 'conversation-2'],
    ['openingId', 'opening-2'],
  ] as const)(
    'a different %s on the same channel retires the pick, the check in flight and the old callback',
    async (part, value) => {
      const { view, props } = await openPreview();
      const release = holdNextCheck();
      await fireEvent.press(screen.getByRole('button', USE));
      const next = { ...props, target: { ...TARGET, [part]: value }, onSelect: jest.fn() };
      await view.rerender(<TemplateChooser {...next} />);
      await release();
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(next.onSelect).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', USE)).toBeNull();
      expect(screen.queryByText('Order {{1}}')).toBeNull();
      await fireEvent.press(await screen.findByRole('button', { name: ROW }));
      await fireEvent.press(screen.getByRole('button', USE));
      await waitFor(() => expect(next.onSelect).toHaveBeenCalledTimes(1));
      expect(next.onSelect).toHaveBeenCalledWith(
        { channelId: CHANNEL, name: 'test_only_order_update', language: 'en' },
        next.target
      );
      expect(props.onSelect).not.toHaveBeenCalled();
    }
  );

  it('starts every other opening clean: no pick, draft or cached list of the old conversation', async () => {
    const { view, props } = await openPreview();
    await view.rerender(
      <TemplateChooser {...props} target={{ ...TARGET, conversationId: 'conversation-2' }} />
    );
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['inbox-template-chooser'] })
        .every((query) => JSON.stringify(query.queryKey).includes('conversation-2'))
    ).toBe(true);
  });

  it('delivers to the latest callback of the same opening, not the one from an earlier render', async () => {
    const { view, props } = await openPreview();
    const latest = jest.fn();
    await view.rerender(<TemplateChooser {...props} onSelect={latest} />);
    await fireEvent.press(screen.getByRole('button', USE));
    await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
    expect(latest).toHaveBeenCalledWith(
      { channelId: CHANNEL, name: 'test_only_order_update', language: 'en' },
      TARGET
    );
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('delivers to the callback registered when the check finishes, not when it started', async () => {
    const { view, props } = await openPreview();
    const release = holdNextCheck();
    await fireEvent.press(screen.getByRole('button', USE));
    const latest = jest.fn();
    await view.rerender(<TemplateChooser {...props} onSelect={latest} />);
    await release();
    await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('reaches no callback once the dialog closes during a check', async () => {
    const { view, props } = await openPreview();
    const release = holdNextCheck();
    await fireEvent.press(screen.getByRole('button', USE));
    await view.rerender(<TemplateChooser {...props} isOpen={false} />);
    await release();
    expect(props.onSelect).not.toHaveBeenCalled();
    await view.rerender(
      <TemplateChooser {...props} target={{ ...TARGET, openingId: 'opening-2' }} />
    );
    expect(await screen.findByRole('button', { name: ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('button', USE)).toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('asks for nothing and shows nothing until the target names a consumer, conversation and opening', async () => {
    await render(<TemplateChooser {...chooser({ target: { ...TARGET, conversationId: ' ' } })} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText('Checking your access to templates')).toBeOnTheScreen();
    expect(server.requests).toHaveLength(0);
  });
});

describe('TemplateChooser retained query callbacks', () => {
  it('control: a retained next-page press does fetch the page while its visit is current', async () => {
    seedTwoPages();
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Load more' }));
    await act(async () => {
      retained();
    });
    expect(await screen.findByRole('button', { name: 'test_only_25, en' })).toBeOnTheScreen();
    expect(server.requests.at(-1)!.searchParams.get('cursor')).toBe('c25');
  });

  it('retained next-page presses dispatch nothing after the dialog closes', async () => {
    seedTwoPages();
    const view = await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Load more' }));
    await view.rerender(<TemplateChooser {...chooser({ isOpen: false })} />);
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
  });

  it('retained next-page presses dispatch nothing after the scope changes', async () => {
    seedTwoPages();
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Load more' }));
    mockSession.value = signedIn('test-user', 'session-2');
    await view.rerender(<TemplateChooser {...props} />);
    await screen.findByRole('button', { name: 'Load more' });
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
  });

  it('retained next-page presses dispatch nothing after a refusal is latched', async () => {
    seedTwoPages();
    await render(<TemplateChooser {...chooser()} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Load more' }));
    server.refuse = () => failure(403, 'forbidden');
    await refetchChooser();
    expect(
      await screen.findByText('You do not have permission to view templates.')
    ).toBeOnTheScreen();
    server.refuse = undefined;
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('a retained next-page press of the old body dispatches nothing after the same scope is ready again', async () => {
    seedTwoPages();
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Load more' }));
    mockSession.value = signedIn('test-user', 'session-1', { isRefetching: true });
    await view.rerender(<TemplateChooser {...props} />);
    mockSession.value = signedIn();
    await view.rerender(<TemplateChooser {...props} />);
    const fresh = await screen.findByRole('button', { name: 'Load more' });
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
    await fireEvent.press(fresh);
    expect(await screen.findByRole('button', { name: 'test_only_25, en' })).toBeOnTheScreen();
  });

  it('a retained retry press dispatches nothing after the scope changes', async () => {
    server.refuse = () => failure(500, 'internal_error');
    const props = chooser();
    const view = await render(<TemplateChooser {...props} />, { wrapper: Wrapper });
    const retained = retainPress(await screen.findByRole('button', { name: 'Try again' }));
    server.refuse = undefined;
    mockSession.value = signedIn('test-user', 'session-2');
    await view.rerender(<TemplateChooser {...props} />);
    await screen.findByRole('button', { name: ROW });
    const before = server.requests.length;
    await act(async () => {
      retained();
    });
    expect(server.requests).toHaveLength(before);
  });
});
