import { WorkspaceRole } from '@repo/contracts';

import { requireWorkspace } from '../../src/middleware/requireWorkspace';
import {
  createMiddlewareApp,
  MEMBER_ID,
  OWNER_MEMBERSHIP,
  TEST_USER,
  WORKSPACE_ID,
} from '../utils/workspaceTestApp';

describe('requireWorkspace', () => {
  it('looks the membership up by the path id and the session user, then exposes the access', async () => {
    const findMembership = jest.fn(async () => ({
      memberId: MEMBER_ID,
      role: WorkspaceRole.MODERATOR,
    }));
    const response = await createMiddlewareApp(requireWorkspace(findMembership)).request(
      `/${WORKSPACE_ID}/ping`
    );
    const body = (await response.json()) as { workspace: { permissions: string[] } };

    expect(response.status).toBe(200);
    expect(findMembership).toHaveBeenCalledWith(WORKSPACE_ID, TEST_USER.id);
    expect(body.workspace).toMatchObject({
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      role: 'moderator',
    });
    expect(body.workspace.permissions).toContain('quickReplies.manage');
    expect(body.workspace.permissions).not.toContain('channels.manage');
  });

  it('returns 404 workspace_not_found when there is no active membership', async () => {
    const response = await createMiddlewareApp(requireWorkspace(async () => null)).request(
      `/${WORKSPACE_ID}/ping`
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: 'workspace_not_found', message: 'Workspace not found.' },
    });
  });

  it('gives a member who was removed, a non-member and a platform admin the same 404', async () => {
    // The finder returns null for all three, so the response cannot tell them apart.
    const findMembership = jest.fn(async () => null);
    const app = createMiddlewareApp(requireWorkspace(findMembership));
    const bodies = await Promise.all(
      [WORKSPACE_ID, '11111111-1111-4111-8111-111111111111'].map(async (id) => {
        const response = await app.request(`/${id}/ping`);
        return { status: response.status, body: await response.json() };
      })
    );

    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[0]?.status).toBe(404);
  });

  it('returns 404 for a malformed id without asking the database', async () => {
    const findMembership = jest.fn(async () => OWNER_MEMBERSHIP);
    const response = await createMiddlewareApp(requireWorkspace(findMembership)).request(
      '/not-a-uuid/ping'
    );

    expect(response.status).toBe(404);
    expect(findMembership).not.toHaveBeenCalled();
  });
});
