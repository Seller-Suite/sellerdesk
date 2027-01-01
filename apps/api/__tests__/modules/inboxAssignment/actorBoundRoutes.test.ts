import { randomUUID } from 'node:crypto';
import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import { Hono } from 'hono';
import {
  assignConversation,
  readAssignment,
  readAssignmentRoster,
} from '../../../src/modules/inboxAssignment/assignment';
import { AssignmentError } from '../../../src/modules/inboxAssignment/errors';
import { createInboxAssignmentRoutes } from '../../../src/modules/inboxAssignment/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const full: Permission[] = ['inbox.read', 'inbox.reply', 'members.view'];
let permissions: Permission[] = full;
jest.mock('@repo/contracts', () => ({
  ...jest.requireActual('@repo/contracts'),
  permissionsForRole: jest.fn(() => permissions),
}));
jest.mock('../../../src/modules/inboxAssignment/assignment');

const read = jest.mocked(readAssignment);
const roster = jest.mocked(readAssignmentRoster);
const assign = jest.mocked(assignConversation);
const workspaceId = randomUUID();
const memberId = randomUUID();
const conversationId = randomUUID();
const teammateId = randomUUID();
const userId = randomUUID();
const user = { id: userId, name: 'Seller', role: 'user' };
const membership = { memberId, role: WorkspaceRole.AGENT };
const thread = `/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}`;
const body = { expectedMemberId: memberId };
const change = { assigneeMemberId: teammateId, expectedAssignmentRevision: 3 };
const assignment = { conversationId, assigneeMemberId: null, assignmentRevision: 3 };
const changed = {
  conversationId,
  assigneeMemberId: teammateId,
  assignmentRevision: 4,
  changed: true,
};
const members = [
  {
    id: memberId,
    displayName: 'Seller',
    role: WorkspaceRole.AGENT,
    joinedAt: '2026-05-01T10:00:00.000Z',
  },
];
const endpoints = [
  { path: '/assignment/actor-bound', method: 'POST', input: body, service: read },
  { path: '/assignment/actor-bound-members', method: 'POST', input: body, service: roster },
  { path: '/assignee/actor-bound', method: 'PUT', input: { ...body, ...change }, service: assign },
] as const;
const { db } = createFakeDatabase([]);

function fixture() {
  let activeUser: typeof user | null = user;
  let activeMember: typeof membership | null = membership;
  const getSessionUser = jest.fn(async () => activeUser);
  const findMembership = jest.fn(async () => activeMember);
  const onChange = jest.fn();
  const app = new Hono().route(
    '/',
    createInboxAssignmentRoutes({ db, getSessionUser, findMembership, onChange })
  );
  const request = (endpoint: (typeof endpoints)[number], input: unknown = endpoint.input) =>
    app.request(thread + endpoint.path, {
      method: endpoint.method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  return {
    request,
    getSessionUser,
    findMembership,
    onChange,
    retireSession: () => {
      activeUser = null;
    },
    retireMember: () => {
      activeMember = null;
    },
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  permissions = full;
  jest.mocked(permissionsForRole).mockImplementation(() => permissions);
  read.mockResolvedValue(assignment);
  roster.mockResolvedValue(members);
  assign.mockResolvedValue({ result: changed, previousAssigneeMemberId: null });
});

async function status(response: Response, expected: number) {
  expect(response.status).toBe(expected);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
}

describe('Actor-bound staged assignment HTTP boundaries', () => {
  it.each(endpoints)(
    'refuses forged expected membership on $path before service',
    async (endpoint) => {
      const { request } = fixture();
      await status(
        await request(endpoint, { ...endpoint.input, expectedMemberId: randomUUID() }),
        404
      );
      expect(endpoint.service).not.toHaveBeenCalled();
    }
  );

  it.each(endpoints)('rejects extra fields and oversized bodies on $path', async (endpoint) => {
    const { request } = fixture();
    await status(await request(endpoint, { ...endpoint.input, userId }), 422);
    await status(await request(endpoint, { ...endpoint.input, userId: 'x'.repeat(700) }), 413);
    expect(endpoint.service).not.toHaveBeenCalled();
  });

  it('attests typed read, roster and change results from the original actor', async () => {
    const { request, onChange } = fixture();
    const expected = [
      { workspaceId, memberId, assignment },
      { workspaceId, memberId, conversationId, members },
      { workspaceId, memberId, result: changed },
    ];
    for (const [index, endpoint] of endpoints.entries()) {
      const response = await request(endpoint);
      await status(response, 200);
      expect(await response.json()).toEqual(expected[index]);
    }
    const actor = { userId, memberId, conversationId, claimedPermissions: full };
    expect(read).toHaveBeenCalledWith(workspaceId, db, actor);
    expect(roster).toHaveBeenCalledWith(workspaceId, db, actor);
    expect(assign).toHaveBeenCalledWith(workspaceId, db, { ...actor, ...change });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it.each(endpoints)(
    'refuses a session which retires before service on $path',
    async (endpoint) => {
      const { request, getSessionUser } = fixture();
      getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
      await status(await request(endpoint), 401);
      expect(endpoint.service).not.toHaveBeenCalled();
    }
  );

  it.each(endpoints)('refuses a membership rebound before service on $path', async (endpoint) => {
    const { request, findMembership } = fixture();
    findMembership
      .mockResolvedValueOnce(membership)
      .mockResolvedValueOnce({ ...membership, memberId: randomUUID() });
    await status(await request(endpoint), 404);
    expect(endpoint.service).not.toHaveBeenCalled();
  });

  it.each(endpoints)('refuses current role capability loss on $path', async (endpoint) => {
    const { request } = fixture();
    jest.mocked(permissionsForRole).mockReturnValueOnce(full).mockReturnValueOnce([]);
    await status(await request(endpoint), 403);
    expect(endpoint.service).not.toHaveBeenCalled();
  });

  it('refuses changed permission fingerprint even when requested permission still exists', async () => {
    const { request } = fixture();
    jest.mocked(permissionsForRole).mockReturnValueOnce(full).mockReturnValueOnce(['inbox.read']);
    await status(await request(endpoints[0]), 403);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(endpoints)(
    'refuses a session retirement during membership lookup on $path',
    async (endpoint) => {
      const { request, getSessionUser } = fixture();
      getSessionUser
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(null);
      await status(await request(endpoint), 401);
      expect(endpoint.service).not.toHaveBeenCalled();
    }
  );

  it.each(endpoints)(
    'maps a current service error on $path without leaking result',
    async (endpoint) => {
      const { request, onChange } = fixture();
      endpoint.service.mockRejectedValueOnce(new AssignmentError('not_found'));
      await status(await request(endpoint), 404);
      expect(onChange).not.toHaveBeenCalled();
    }
  );

  it.each(endpoints)(
    'prioritizes retired authorization over a service error on $path',
    async (endpoint) => {
      const { request, getSessionUser, onChange } = fixture();
      getSessionUser
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(null);
      endpoint.service.mockRejectedValueOnce(new AssignmentError('conflict', 7));
      const response = await request(endpoint);
      await status(response, 401);
      expect(await response.text()).not.toContain('currentRevision');
      expect(onChange).not.toHaveBeenCalled();
    }
  );

  it('withholds successful reads, roster, and committed change after actor retirement', async () => {
    for (const endpoint of endpoints) {
      const { request, findMembership } = fixture();
      findMembership
        .mockResolvedValueOnce(membership)
        .mockResolvedValueOnce(membership)
        .mockResolvedValueOnce(null);
      const response = await request(endpoint);
      await status(response, 404);
      expect(await response.text()).not.toContain(teammateId);
    }
  });

  it('does not emit a hint or change on an idempotent replay and withholds stale post-commit details', async () => {
    const { request, onChange } = fixture();
    assign.mockResolvedValueOnce({
      result: { ...changed, changed: false },
      previousAssigneeMemberId: teammateId,
    });
    const response = await request(endpoints[2]);
    await status(response, 200);
    expect((await response.json()).result.changed).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
});
