import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { MEMBER_ADMIN_ERROR_CODES, WorkspaceRole, type ManagedMember } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { MEMBERS_COPY } from '@/workspaceMembers/constants';
import { MembersScreen } from '@/workspaceMembers/membersScreen';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

const clients = new Set<QueryClient>();
afterEach(() => {
  clients.forEach((client) => client.clear());
  clients.clear();
});
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const SELF_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const AGENT_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OWNER_VIEW: ManagedMember[] = [
  {
    id: SELF_ID,
    displayName: 'Synthetic Owner',
    role: WorkspaceRole.OWNER,
    joinedAt: '2026-11-01T10:00:00.000Z',
    version: '10',
    isCurrent: true,
    assignableRoles: [WorkspaceRole.ADMIN],
    canRemove: true,
  },
  {
    id: AGENT_ID,
    displayName: 'Synthetic Agent',
    role: WorkspaceRole.AGENT,
    joinedAt: '2026-12-01T10:00:00.000Z',
    version: '20',
    isCurrent: false,
    assignableRoles: [WorkspaceRole.MODERATOR],
    canRemove: true,
  },
];
const AGENT_VIEW: ManagedMember[] = OWNER_VIEW.map((member) => ({
  ...member,
  assignableRoles: [],
  canRemove: member.isCurrent,
}));

/** The roster body the server returns for these members, with the write gate on unless said otherwise. */
function rosterBody(members: ManagedMember[], writesEnabled = true) {
  return { workspaceId: WORKSPACE_ID, currentMemberId: SELF_ID, writesEnabled, members };
}

type FetchCall = [RequestInfo | URL, RequestInit?];
type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** Builds a fetch mock whose roster answer is mutable and whose write answers come from the given handler. */
function createServer(
  options: {
    members?: ManagedMember[];
    roster?: () => Response | Promise<Response>;
    write?: Handler;
  } = {}
) {
  const state = { members: options.members ?? OWNER_VIEW };
  const fetchMock = jest.fn<Promise<Response>, FetchCall>(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/members/management')) {
      return options.roster ? options.roster() : Response.json(rosterBody(state.members));
    }
    return options.write ? options.write(url, init) : Response.json({}, { status: 500 });
  });
  const writes = () => fetchMock.mock.calls.filter(([, init]) => init?.method !== 'GET');
  return { fetchMock, writes };
}

/** Renders the screen for a signed-in member with the API client backed by the fetch mock. */
async function renderScreen(
  fetchMock: jest.Mock<Promise<Response>, FetchCall>,
  onLeftWorkspace = jest.fn()
) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const storage = { read: async () => null, write: async () => undefined };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.add(queryClient);
  await render(
    <ThemeModeProvider storage={storage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <MembersScreen
            onLeftWorkspace={onLeftWorkspace}
            ready
            opening={{ memberId: SELF_ID, isCurrent: () => true, subscribe: () => () => undefined }}
            scopeKey="scope-1"
            workspaceId={WORKSPACE_ID}
          />
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  return { queryClient, onLeftWorkspace };
}

/** Reads the idempotency key a write carried. */
function keyOf(call: FetchCall) {
  const headers = new Headers(call[1]?.headers);
  return headers.get('Idempotency-Key');
}

const roleChanged = () =>
  Response.json({
    member: { id: AGENT_ID, role: WorkspaceRole.MODERATOR, version: '21' },
    previousRole: WorkspaceRole.AGENT,
    replayed: false,
  });
const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });

describe('MembersScreen', () => {
  describe('reading the team', () => {
    it('shows a loading state, then every member with role and join date', async () => {
      let release: (response: Response) => void = () => undefined;
      const pending = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const { fetchMock } = createServer({ roster: () => pending });
      await renderScreen(fetchMock);

      expect(screen.getAllByLabelText(MEMBERS_COPY.loadingLabel).length).toBeGreaterThan(0);
      expect(screen.queryByText(/Synthetic Agent/)).not.toBeOnTheScreen();
      release(Response.json(rosterBody(OWNER_VIEW)));

      expect(await screen.findByText(/Synthetic Agent/)).toBeOnTheScreen();
      expect(screen.getByText(/Synthetic Owner \(You\)/)).toBeOnTheScreen();
      expect(screen.getByText(/Agent · Joined/)).toBeOnTheScreen();
      expect(screen.getByText(/Owner · Joined/)).toBeOnTheScreen();
    });

    it('offers no management actions to a member who cannot manage, and says why', async () => {
      const { fetchMock } = createServer({ members: AGENT_VIEW });
      await renderScreen(fetchMock);

      await screen.findByText(/Synthetic Agent/);
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.readOnlyHint)).toBeOnTheScreen();
    });

    it('hides every assign, remove and leave control while the write gate is off', async () => {
      const { fetchMock } = createServer({
        roster: () =>
          Response.json(
            rosterBody(
              AGENT_VIEW.map((member) => ({ ...member, canRemove: false })),
              false
            )
          ),
      });
      await renderScreen(fetchMock);

      await screen.findByText(/Synthetic Agent/);
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: MEMBERS_COPY.leave })).not.toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    });

    it('shows an access-denied state, with no list, when the team is not visible to this person', async () => {
      const { fetchMock } = createServer({ roster: () => refusal(404, 'workspace_not_found') });
      await renderScreen(fetchMock);

      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    });

    it('shows a recoverable error and loads again when retried', async () => {
      let attempts = 0;
      const { fetchMock } = createServer({
        roster: () => {
          attempts += 1;
          return attempts === 1
            ? refusal(500, 'internal_error')
            : Response.json(rosterBody(OWNER_VIEW));
        },
      });
      await renderScreen(fetchMock);

      expect(await screen.findByText(MEMBERS_COPY.loadFailed)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.retry }));
      expect(await screen.findByText(/Synthetic Agent/)).toBeOnTheScreen();
    });

    it('shows a connection error when the request never arrives', async () => {
      const { fetchMock } = createServer({
        roster: () => Promise.reject(new TypeError('Network request failed')),
      });
      await renderScreen(fetchMock);
      expect(await screen.findByText(MEMBERS_COPY.networkFailed)).toBeOnTheScreen();
    });
  });

  describe('changing a role', () => {
    it('asks first, sends nothing on cancel, then sends the version and a key on confirm and refreshes', async () => {
      const { fetchMock, writes } = createServer({ write: () => roleChanged() });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );

      expect(await screen.findByText(MEMBERS_COPY.roleChangeTitle)).toBeOnTheScreen();
      expect(screen.getByText(/Make Synthetic Agent Moderator\?/)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.cancel }));
      expect(writes()).toHaveLength(0);

      await fireEvent.press(screen.getByRole('button', { name: 'Make Synthetic Agent Moderator' }));
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );

      expect(await screen.findByText(MEMBERS_COPY.roleChanged)).toBeOnTheScreen();
      expect(writes()).toHaveLength(1);
      const [url, init] = writes()[0]!;
      expect(String(url)).toBe(
        `http://api.test/api/workspaces/${WORKSPACE_ID}/members/${AGENT_ID}`
      );
      expect(init?.method).toBe('PATCH');
      expect(JSON.parse(String(init?.body))).toEqual({
        role: WorkspaceRole.MODERATOR,
        expectedVersion: '20',
      });
      expect(keyOf(writes()[0]!)).toBeTruthy();
      const rosterReads = fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith('/management')
      );
      expect(rosterReads.length).toBeGreaterThanOrEqual(2);
    });

    it('warns when the member is changing their own role', async () => {
      const { fetchMock } = createServer({ write: () => roleChanged() });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Owner Admin' })
      );
      expect(await screen.findByText(/You are changing your own role/)).toBeOnTheScreen();
    });

    it('closes the dialog and shows why when the member changed in the meantime', async () => {
      const { fetchMock } = createServer({
        write: () => refusal(409, MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );

      expect(await screen.findByText(MEMBERS_COPY.versionConflict)).toBeOnTheScreen();
      await waitFor(() =>
        expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen()
      );
    });

    it('explains a permission refusal', async () => {
      const { fetchMock } = createServer({ write: () => refusal(403, 'forbidden') });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );
      expect(await screen.findByText(MEMBERS_COPY.forbidden)).toBeOnTheScreen();
    });

    it('keeps the dialog open on a recoverable failure and retries with the same key', async () => {
      let attempts = 0;
      const { fetchMock, writes } = createServer({
        write: () => {
          attempts += 1;
          return attempts === 1 ? refusal(503, 'service_unavailable') : roleChanged();
        },
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );

      expect(await screen.findByText(MEMBERS_COPY.unavailable)).toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.roleChangeTitle)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.roleChangeConfirm }));

      expect(await screen.findByText(MEMBERS_COPY.roleChanged)).toBeOnTheScreen();
      expect(writes()).toHaveLength(2);
      expect(keyOf(writes()[0]!)).toBe(keyOf(writes()[1]!));
    });

    it('shows a connection error inside the dialog', async () => {
      const { fetchMock } = createServer({
        write: () => Promise.reject(new TypeError('Network request failed')),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );
      expect(await screen.findByText(MEMBERS_COPY.networkFailed)).toBeOnTheScreen();
    });
  });

  describe('removing and leaving', () => {
    it('confirms the consequence, then removes the member and refreshes', async () => {
      const { fetchMock, writes } = createServer({
        write: () => Response.json({ memberId: AGENT_ID, outcome: 'removed', replayed: false }),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(await screen.findByRole('button', { name: 'Remove Synthetic Agent' }));

      expect(await screen.findByText(MEMBERS_COPY.removeTitle)).toBeOnTheScreen();
      expect(screen.getByText(/They lose access to this workspace immediately/)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.removeConfirm }));

      expect(await screen.findByText(MEMBERS_COPY.memberRemoved)).toBeOnTheScreen();
      const [url, init] = writes()[0]!;
      expect(String(url)).toBe(
        `http://api.test/api/workspaces/${WORKSPACE_ID}/members/${AGENT_ID}/remove`
      );
      expect(JSON.parse(String(init?.body))).toEqual({ expectedVersion: '20' });
    });

    it('lets the signed-in member leave and tells the host', async () => {
      const { fetchMock } = createServer({
        write: () => Response.json({ memberId: SELF_ID, outcome: 'left', replayed: false }),
      });
      const { onLeftWorkspace, queryClient } = await renderScreen(fetchMock);
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      await fireEvent.press(await screen.findByRole('button', { name: MEMBERS_COPY.leave }));

      expect(await screen.findByText(MEMBERS_COPY.leaveTitle)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.leaveConfirm }));

      expect(await screen.findByText(MEMBERS_COPY.memberLeft)).toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.leftDescription)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic Agent/)).not.toBeOnTheScreen();
      expect(onLeftWorkspace).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY });
    });

    it('explains that a workspace must keep an owner', async () => {
      const { fetchMock } = createServer({
        write: () => refusal(409, MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED),
      });
      const { onLeftWorkspace } = await renderScreen(fetchMock);
      await fireEvent.press(await screen.findByRole('button', { name: MEMBERS_COPY.leave }));
      await fireEvent.press(await screen.findByRole('button', { name: MEMBERS_COPY.leaveConfirm }));

      expect(await screen.findByText(MEMBERS_COPY.lastOwner)).toBeOnTheScreen();
      expect(onLeftWorkspace).not.toHaveBeenCalled();
    });
  });

  describe('keeping the screen truthful after a change', () => {
    /** A roster that answers the first read normally and every later read with the given response. */
    function rosterThenAfter(after: () => Response) {
      let reads = 0;
      return () => {
        reads += 1;
        return reads === 1 ? Response.json(rosterBody(OWNER_VIEW)) : after();
      };
    }

    it('shows the change result and an error, but no stale names, when the refresh after a change fails', async () => {
      const { fetchMock } = createServer({
        roster: rosterThenAfter(() => refusal(500, 'internal_error')),
        write: () => roleChanged(),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );

      expect(await screen.findByText(MEMBERS_COPY.loadFailed)).toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.roleChanged)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic Agent/)).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
    });

    it('does not reload the list after a failure that may simply be retried', async () => {
      const { fetchMock } = createServer({
        write: () => refusal(503, 'service_unavailable'),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );
      await screen.findByText(MEMBERS_COPY.unavailable);

      const rosterReads = fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith('/management')
      );
      expect(rosterReads).toHaveLength(1);
    });

    it('replaces the list with the access-denied state when the refresh says the member is gone', async () => {
      const { fetchMock } = createServer({
        roster: rosterThenAfter(() => refusal(404, 'workspace_not_found')),
        write: () => roleChanged(),
      });
      await renderScreen(fetchMock);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );

      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic Agent/)).not.toBeOnTheScreen();
    });

    it('refreshes the workspace list after the signed-in member changes their own role, not someone else’s', async () => {
      const { fetchMock } = createServer({
        write: (url) =>
          url.endsWith(SELF_ID)
            ? Response.json({
                member: { id: SELF_ID, role: WorkspaceRole.ADMIN, version: '11' },
                previousRole: WorkspaceRole.OWNER,
                replayed: false,
              })
            : roleChanged(),
      });
      const { queryClient } = await renderScreen(fetchMock);
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );
      await screen.findByText(MEMBERS_COPY.roleChanged);
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY });

      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Owner Admin' })
      );
      await fireEvent.press(
        await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
      );
      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY })
      );
    });
  });
});
