import { randomUUID } from 'node:crypto';
import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import { Hono } from 'hono';
import {
  assignConversation,
  readAssignment,
} from '../../../src/modules/inboxAssignment/assignment';
import { AssignmentError } from '../../../src/modules/inboxAssignment/errors';
import { createInboxAssignmentRoutes } from '../../../src/modules/inboxAssignment/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

// Permissions are decided per test so a member without the reply permission can be exercised; no stock role lacks it.
let grantedPermissions: Permission[] = [];
jest.mock('@repo/contracts', () => ({
  ...jest.requireActual('@repo/contracts'),
  permissionsForRole: jest.fn(() => grantedPermissions),
}));
jest.mock('../../../src/modules/inboxAssignment/assignment');

const readMock = jest.mocked(readAssignment);
const assignMock = jest.mocked(assignConversation);
const workspaceId = randomUUID();
const actorMemberId = randomUUID();
const conversationId = randomUUID();
const teammateId = randomUUID();
const sessionUserId = randomUUID();
const thread = `/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}`;
const { db } = createFakeDatabase([]);

function build(onChange = jest.fn()) {
  const app = new Hono().route(
    '/',
    createInboxAssignmentRoutes({
      db,
      onChange,
      getSessionUser: async (headers) => {
        if (headers.has('session-failure')) throw new Error('session store down');
        return headers.has('anonymous')
          ? null
          : { id: sessionUserId, name: 'Seller', role: 'user' };
      },
      findMembership: async (id) =>
        id === workspaceId ? { memberId: actorMemberId, role: WorkspaceRole.AGENT } : null,
    })
  );
  const put = (body: unknown) =>
    app.request(thread + '/assignee', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { app, put, onChange };
}

const validBody = { assigneeMemberId: teammateId, expectedAssignmentRevision: 3 };
const changedResult = {
  conversationId,
  assigneeMemberId: teammateId,
  assignmentRevision: 4,
  changed: true,
};
const changed = { result: changedResult, previousAssigneeMemberId: null };
const NO_STORE = 'private, no-store';

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(permissionsForRole).mockImplementation(() => grantedPermissions);
  grantedPermissions = ['inbox.read', 'inbox.reply'];
});

describe('Inbox assignment routes: access', () => {
  it('requires a session and hides workspaces the caller does not belong to', async () => {
    const { app } = build();
    expect(
      (await app.request(thread + '/assignment', { headers: { anonymous: '1' } })).status
    ).toBe(401);
    expect(
      (await app.request(thread.replace(workspaceId, randomUUID()) + '/assignment')).status
    ).toBe(404);
    expect(readMock).not.toHaveBeenCalled();
  });

  it('lets a read-only member see the assignment but not change it', async () => {
    grantedPermissions = ['inbox.read'];
    readMock.mockResolvedValue({ conversationId, assigneeMemberId: null, assignmentRevision: 2 });
    const { app, put } = build();
    expect((await app.request(thread + '/assignment')).status).toBe(200);
    const refused = await put(validBody);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe('forbidden');
    expect(assignMock).not.toHaveBeenCalled();
  });

  it('refuses a member without inbox.read both ways', async () => {
    grantedPermissions = [];
    const { app, put } = build();
    expect((await app.request(thread + '/assignment')).status).toBe(403);
    expect((await put(validBody)).status).toBe(403);
    expect(readMock).not.toHaveBeenCalled();
    expect(assignMock).not.toHaveBeenCalled();
  });

  it('answers 404 for a malformed conversation id before touching the service', async () => {
    const { app } = build();
    const response = await app.request(
      `/api/workspaces/${workspaceId}/inbox/conversations/not-a-uuid/assignment`
    );
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('conversation_not_found');
    expect(readMock).not.toHaveBeenCalled();
  });
});

describe('Inbox assignment routes: changes', () => {
  it('takes the actor and workspace from the session, never from the body', async () => {
    assignMock.mockResolvedValue(changed);
    const { put } = build();
    const response = await put(validBody);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(changedResult);
    expect(assignMock).toHaveBeenCalledWith(workspaceId, db, {
      ...validBody,
      userId: sessionUserId,
      memberId: actorMemberId,
      claimedPermissions: ['inbox.read', 'inbox.reply'],
      conversationId,
    });
    const forged = await put({ ...validBody, actorMemberId: randomUUID() });
    expect(forged.status).toBe(422);
    expect(assignMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a body that carries a role, the retired expected assignee or no revision', async () => {
    const { put } = build();
    expect((await put({ ...validBody, role: 'owner' })).status).toBe(422);
    expect((await put({ ...validBody, expectedAssigneeMemberId: null })).status).toBe(422);
    const missing = await put({ assigneeMemberId: teammateId });
    expect(missing.status).toBe(422);
    expect((await missing.json()).error.fields).toHaveProperty('expectedAssignmentRevision');
    expect(assignMock).not.toHaveBeenCalled();
  });

  it('notifies after commit only when the handler changed, and survives a failing hint', async () => {
    const onChange = jest.fn().mockRejectedValue(new Error('offline'));
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      assignMock.mockResolvedValueOnce(changed);
      const { put } = build(onChange);
      expect((await put(validBody)).status).toBe(200);
      expect(onChange).toHaveBeenCalledWith({
        workspaceId,
        conversationId,
        actorMemberId,
        assigneeMemberId: teammateId,
        previousAssigneeMemberId: null,
      });
      expect(warning).toHaveBeenCalledTimes(1);
      assignMock.mockResolvedValueOnce({
        ...changed,
        result: { ...changedResult, changed: false },
      });
      expect((await put(validBody)).status).toBe(200);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });

  it.each([
    ['not_found', 404, 'conversation_not_found'],
    ['actor_unavailable', 403, 'forbidden'],
    ['assignee_unavailable', 422, 'assignee_unavailable'],
    ['conflict', 409, 'assignment_conflict'],
  ] as const)('maps the %s refusal to %i %s', async (code, status, apiCode) => {
    assignMock.mockRejectedValue(new AssignmentError(code));
    const { put, onChange } = build();
    const response = await put(validBody);
    expect(response.status).toBe(status);
    expect((await response.json()).error.code).toBe(apiCode);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the current revision with a conflict so the client can resynchronise', async () => {
    assignMock.mockRejectedValue(new AssignmentError('conflict', 9));
    const { put } = build();
    const response = await put(validBody);
    expect((await response.json()).error.details).toEqual({ currentRevision: 9 });
  });

  it('reads a missing conversation as 404 and lets unexpected failures through as 500', async () => {
    const { app, put } = build();
    readMock.mockRejectedValueOnce(new AssignmentError('not_found'));
    expect((await app.request(thread + '/assignment')).status).toBe(404);
    const failure = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      assignMock.mockRejectedValue(new Error('boom'));
      expect((await put(validBody)).status).toBe(500);
    } finally {
      failure.mockRestore();
    }
  });
});

describe('Inbox assignment routes: private responses and public projection', () => {
  it('marks every status private and uncacheable, including refusals before the service runs', async () => {
    const { app, put } = build();
    const seen: number[] = [];
    const check = async (response: Response | Promise<Response>) => {
      const resolved = await response;
      seen.push(resolved.status);
      expect(resolved.headers.get('Cache-Control')).toBe(NO_STORE);
    };
    readMock.mockResolvedValue({ conversationId, assigneeMemberId: null, assignmentRevision: 0 });
    assignMock.mockResolvedValue(changed);
    await check(app.request(thread + '/assignment'));
    await check(put(validBody));
    await check(app.request(thread + '/assignment', { headers: { anonymous: '1' } }));
    await check(app.request(thread.replace(workspaceId, randomUUID()) + '/assignment'));
    await check(app.request(thread.replace(conversationId, 'bad') + '/assignment'));
    await check(put({ nonsense: true }));
    await check(
      app.request(thread + '/assignee', {
        method: 'PUT',
        headers: { 'content-type': 'x/y' },
        body: '{}',
      })
    );
    await check(
      app.request(thread + '/assignee', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: '{',
      })
    );
    grantedPermissions = ['inbox.read'];
    await check(put(validBody));
    grantedPermissions = ['inbox.read', 'inbox.reply'];
    for (const code of [
      'not_found',
      'actor_unavailable',
      'assignee_unavailable',
      'conflict',
    ] as const) {
      assignMock.mockRejectedValueOnce(new AssignmentError(code));
      await check(put(validBody));
    }
    expect(new Set(seen)).toEqual(new Set([200, 401, 404, 400, 422, 403, 409]));
  });

  it('marks an unexpected server failure and a failing session lookup private as well', async () => {
    const failure = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { app, put } = build();
      assignMock.mockRejectedValue(new Error('boom'));
      const crashed = await put(validBody);
      expect(crashed.status).toBe(500);
      expect(crashed.headers.get('Cache-Control')).toBe(NO_STORE);
      const noSession = await app.request(thread + '/assignment', {
        headers: { 'session-failure': '1' },
      });
      expect(noSession.status).toBe(500);
      expect(noSession.headers.get('Cache-Control')).toBe(NO_STORE);
    } finally {
      failure.mockRestore();
    }
  });

  it('passes the authenticated user and member to a read and returns only the public fields', async () => {
    readMock.mockResolvedValue({
      conversationId,
      assigneeMemberId: teammateId,
      assignmentRevision: 2,
    });
    const { app } = build();
    const response = await app.request(thread + '/assignment');
    expect(await response.json()).toEqual({
      conversationId,
      assigneeMemberId: teammateId,
      assignmentRevision: 2,
    });
    expect(readMock).toHaveBeenCalledWith(workspaceId, db, {
      userId: sessionUserId,
      memberId: actorMemberId,
      claimedPermissions: ['inbox.read', 'inbox.reply'],
      conversationId,
    });
  });

  it('fails closed with a private 500 instead of releasing a field outside the public projection', async () => {
    const failure = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      readMock.mockResolvedValue({
        conversationId,
        assigneeMemberId: teammateId,
        assignmentRevision: 2,
        previousAssigneeMemberId: randomUUID(),
      } as never);
      assignMock.mockResolvedValue({
        result: { ...changedResult, previousAssigneeMemberId: randomUUID() },
        previousAssigneeMemberId: null,
      } as never);
      const { app, put } = build();
      for (const response of [await app.request(thread + '/assignment'), await put(validBody)]) {
        expect(response.status).toBe(500);
        expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(await response.text()).not.toContain('previousAssigneeMemberId');
      }
    } finally {
      failure.mockRestore();
    }
  });
});
