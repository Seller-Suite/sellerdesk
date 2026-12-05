import { WorkspaceRole, type Permission } from '@repo/contracts';

import { requirePermission } from '../../src/middleware/requirePermission';
import { requireWorkspace } from '../../src/middleware/requireWorkspace';
import { createMiddlewareApp, MEMBER_ID, WORKSPACE_ID } from '../utils/workspaceTestApp';

/** Requests a route that needs the permission, signed in with the given workspace role. */
function request(role: WorkspaceRole, permission: Permission) {
  const app = createMiddlewareApp(
    requireWorkspace(async () => ({ memberId: MEMBER_ID, role })),
    requirePermission(permission)
  );
  return app.request(`/${WORKSPACE_ID}/ping`);
}

describe('requirePermission', () => {
  it.each([
    [WorkspaceRole.MODERATOR, 'quickReplies.manage', 200],
    [WorkspaceRole.AGENT, 'quickReplies.manage', 403],
    [WorkspaceRole.MODERATOR, 'channels.manage', 403],
    [WorkspaceRole.ADMIN, 'channels.manage', 200],
    [WorkspaceRole.ADMIN, 'workspace.owner', 403],
    [WorkspaceRole.OWNER, 'workspace.owner', 200],
  ] as const)('%s asking for %s gets %i', async (role, permission, status) => {
    expect((await request(role, permission)).status).toBe(status);
  });

  it('returns the forbidden envelope', async () => {
    const response = await request(WorkspaceRole.AGENT, 'channels.manage');
    expect(await response.json()).toEqual({
      error: { code: 'forbidden', message: 'You do not have permission to do this.' },
    });
  });
});
