import { WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { Hono } from 'hono';

import { errorHandler } from '../../../../src/middleware/errorHandler';
import { requireAuth } from '../../../../src/middleware/requireAuth';
import type { AuthContext, RequestContext } from '../../../../src/middleware/types';
import { createWorkspaceListHandler } from '../../../../src/modules/workspaces/list/handler';
import { WorkspaceListActorGoneError } from '../../../../src/modules/workspaces/list/listWorkspaces';
import { TEST_USER, WORKSPACE_ID } from '../../../utils/workspaceTestApp';

const LISTED: WorkspaceListItem = {
  id: WORKSPACE_ID,
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['workspace.owner'],
};

/** Mounts the handler behind the session check with a stubbed reader. */
function setup(reader: (userId: string) => Promise<WorkspaceListItem[]>) {
  const listWorkspaces = jest.fn(reader);
  const routes = new Hono<AuthContext>()
    .use(
      '*',
      requireAuth(async () => TEST_USER)
    )
    .get('/', createWorkspaceListHandler(listWorkspaces));
  const app = new Hono<RequestContext>().route('/', routes).onError(errorHandler);
  return { app, listWorkspaces };
}

describe('workspace list handler', () => {
  it('answers 200 with the list for the session user only, privately', async () => {
    const { app, listWorkspaces } = setup(async () => [LISTED]);

    const response = await app.request('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ workspaces: [LISTED] });
    expect(listWorkspaces).toHaveBeenCalledTimes(1);
    expect(listWorkspaces).toHaveBeenCalledWith(TEST_USER.id);
  });

  it('answers 200 with an empty list for an account that has no workspace', async () => {
    const { app } = setup(async () => []);

    const response = await app.request('/');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaces: [] });
  });

  it('answers a private 401 when the reader reports the account gone', async () => {
    const { app } = setup(async () => {
      throw new WorkspaceListActorGoneError();
    });

    const response = await app.request('/');

    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      error: { code: 'unauthorized', message: 'Sign in to continue.' },
    });
  });

  it('answers a generic 500 for any other failure, without its message', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { app } = setup(async () => {
        throw new Error('password=hunter2 connection refused');
      });

      const response = await app.request('/');

      expect(response.status).toBe(500);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.text()).not.toContain('hunter2');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not release a list that breaks the public contract', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { app } = setup(async () => [
        { ...LISTED, role: 'overlord' } as unknown as WorkspaceListItem,
      ]);

      const response = await app.request('/');

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('overlord');
    } finally {
      spy.mockRestore();
    }
  });
});
