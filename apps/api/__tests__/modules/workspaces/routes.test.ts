import { WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { Hono } from 'hono';

import { createSessionUserReader } from '../../../src/modules/auth/utils';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import type {
  CreateWorkspaceResult,
  WorkspacesDependencies,
} from '../../../src/modules/workspaces/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

/** The required business details as a client sends them. */
const DETAILS_BODY = { category: 'Other', country: 'IN', currency: 'INR' };
const DETAILS_PARSED = { category: 'Other', country: 'IN', currency: 'INR' };

const OTHER_WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

const created: WorkspaceListItem = {
  id: WORKSPACE_ID,
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['workspace.owner'],
};

/** Mounts the workspace routes with stubbed dependencies; override any of them per test. */
function setup(overrides: Partial<WorkspacesDependencies> = {}) {
  const dependencies = {
    getSessionUser: jest.fn(async () => TEST_USER),
    findMembership: jest.fn(async (workspaceId: string) =>
      workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role: WorkspaceRole.AGENT } : null
    ),
    listWorkspaces: jest.fn(async () => [created]),
    createWorkspace: jest.fn(async (): Promise<CreateWorkspaceResult> => ({
      status: 'created',
      workspace: created,
      replayed: false,
    })),
    listMembers: jest.fn(async () => []),
    ...overrides,
  };
  const app = new Hono().route('/api/workspaces', createWorkspaceRoutes(dependencies));
  return { app, dependencies };
}

/** Sends a JSON POST to the create route, with optional extra headers. */
function postCreate(
  app: ReturnType<typeof setup>['app'],
  body: unknown,
  headers: Record<string, string> = {}
) {
  return app.request('/api/workspaces', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('workspace routes: authentication', () => {
  it.each([
    ['GET', '/api/workspaces'],
    ['POST', '/api/workspaces'],
    ['GET', `/api/workspaces/${WORKSPACE_ID}/members`],
  ])('%s %s returns 401 without a verified session', async (method, path) => {
    const { app, dependencies } = setup({ getSessionUser: jest.fn(async () => null) });
    const response = await app.request(path, { method });

    expect(response.status).toBe(401);
    expect(dependencies.listWorkspaces).not.toHaveBeenCalled();
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    expect(dependencies.listMembers).not.toHaveBeenCalled();
  });
});

describe('GET /api/workspaces', () => {
  it("lists only the caller's workspaces, privately", async () => {
    const { app, dependencies } = setup();
    const response = await app.request('/api/workspaces');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ workspaces: [created] });
    expect(dependencies.listWorkspaces).toHaveBeenCalledWith(TEST_USER.id);
  });
});

describe('GET /api/workspaces/plans', () => {
  it('no longer exists: plans are never listed or chosen through the API', async () => {
    const { app } = setup();
    const response = await app.request('/api/workspaces/plans');
    expect(response.status).toBe(404);
  });
});

describe('POST /api/workspaces', () => {
  it.each(['growth', 'pro', 'unknown'])(
    'ignores a client-supplied plan code "%s" instead of acting on it',
    async (planCode) => {
      const { app, dependencies } = setup();
      const response = await postCreate(app, {
        name: 'Acme',
        ...DETAILS_BODY,
        timezone: 'Asia/Kolkata',
        planCode,
      });
      expect(response.status).toBe(201);
      expect(dependencies.createWorkspace).toHaveBeenCalledTimes(1);
      expect(dependencies.createWorkspace).toHaveBeenCalledWith(
        expect.not.objectContaining({ planCode })
      );
    }
  );

  it('creates a workspace for the caller and returns 201 with the owner role', async () => {
    const { app, dependencies } = setup();
    const response = await postCreate(app, {
      name: '  Acme  ',
      ...DETAILS_BODY,
      timezone: 'Asia/Kolkata',
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ workspace: created });
    expect(dependencies.createWorkspace).toHaveBeenCalledWith({
      user: TEST_USER,
      name: 'Acme',
      ...DETAILS_PARSED,
      timezone: 'Asia/Kolkata',
    });
  });

  it('leaves the timezone to the server default when none is sent', async () => {
    const { app, dependencies } = setup();
    await postCreate(app, { name: 'Acme', ...DETAILS_BODY });

    expect(dependencies.createWorkspace).toHaveBeenCalledWith({
      user: TEST_USER,
      name: 'Acme',
      ...DETAILS_PARSED,
      timezone: undefined,
    });
  });

  it('normalizes the business details before creating', async () => {
    const { app, dependencies } = setup();
    const response = await postCreate(app, {
      name: 'Acme',
      category: 'Handmade candles',
      country: ' in ',
      currency: 'inr',
      description: '  Handloom sarees ',
      websiteUrl: ' https://acme.example.test ',
      taxId: ' 27AAPFU0939F1ZV ',
      companyEmail: ' Hello@Acme.Example.Test ',
    });

    expect(response.status).toBe(201);
    expect(dependencies.createWorkspace).toHaveBeenCalledWith({
      user: TEST_USER,
      name: 'Acme',
      timezone: undefined,
      category: 'Handmade candles',
      country: 'IN',
      currency: 'INR',
      description: 'Handloom sarees',
      websiteUrl: 'https://acme.example.test',
      taxId: '27AAPFU0939F1ZV',
      companyEmail: 'hello@acme.example.test',
    });
  });

  it.each([
    ['category', { category: undefined }],
    ['country', { country: undefined }],
    ['currency', { currency: undefined }],
    ['blank category', { category: '   ' }],
    ['long category', { category: 'x'.repeat(81) }],
    ['unknown country', { country: 'ZZ' }],
    ['unknown currency', { currency: 'XYZ' }],
    ['invalid country', { country: 'India' }],
    ['invalid currency', { currency: 'RUPEE' }],
    ['invalid website', { websiteUrl: 'ftp://acme.example.test' }],
    ['invalid company email', { companyEmail: 'nope' }],
  ])(
    'returns 422 when the %s is missing or invalid, and creates nothing',
    async (_label, patch) => {
      const { app, dependencies } = setup();
      const response = await postCreate(app, { name: 'Acme', ...DETAILS_BODY, ...patch });

      expect(response.status).toBe(422);
      expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    }
  );

  it('passes a valid Idempotency-Key to the create command', async () => {
    const { app, dependencies } = setup();
    await postCreate(app, { name: 'Acme', ...DETAILS_BODY }, { 'Idempotency-Key': 'req-123' });

    expect(dependencies.createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'req-123' })
    );
  });

  it('returns 200 with the first workspace when the key was already used', async () => {
    const { app } = setup({
      createWorkspace: jest.fn(async (): Promise<CreateWorkspaceResult> => ({
        status: 'created',
        workspace: created,
        replayed: true,
      })),
    });
    const response = await postCreate(
      app,
      { name: 'Acme', ...DETAILS_BODY },
      { 'Idempotency-Key': 'req-123' }
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspace: created });
  });

  it.each(['', 'has space', 'x'.repeat(129)])(
    'returns 422 validation_failed for the invalid Idempotency-Key %j and creates nothing',
    async (key) => {
      const { app, dependencies } = setup();
      const response = await postCreate(
        app,
        { name: 'Acme', ...DETAILS_BODY },
        { 'Idempotency-Key': key }
      );

      expect(response.status).toBe(422);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'validation_failed'
      );
      expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    }
  );

  it('returns 422 validation_failed with field messages and creates nothing', async () => {
    const { app, dependencies } = setup();
    const response = await postCreate(app, {
      name: '   ',
      ...DETAILS_BODY,
      timezone: 'Mars/Olympus',
    });
    const body = (await response.json()) as {
      error: { code: string; fields: Record<string, string> };
    };

    expect(response.status).toBe(422);
    expect(body.error.code).toBe('validation_failed');
    expect(Object.keys(body.error.fields).sort()).toEqual(['name', 'timezone']);
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();
  });

  it('returns 400 malformed_request for a body that is not JSON', async () => {
    const { app, dependencies } = setup();
    const response = await postCreate(app, '{not json');

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'malformed_request'
    );
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();
  });

  it('returns 403 plan_limit_reached with the limit key, limit and current count', async () => {
    const { app } = setup({
      createWorkspace: jest.fn(async (): Promise<CreateWorkspaceResult> => ({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 1,
        current: 1,
      })),
    });
    const response = await postCreate(app, { name: 'Acme', ...DETAILS_BODY });
    const body = (await response.json()) as {
      error: { code: string; details?: unknown; fields?: unknown };
    };

    expect(response.status).toBe(403);
    expect(body.error.code).toBe('plan_limit_reached');
    expect(body.error.details).toEqual({ limitKey: 'workspaces.max', limit: 1, current: 1 });
    expect(body.error).not.toHaveProperty('fields');
  });

  it('returns 403 plan_limit_reached with a limit of 0 for a suspended billing account', async () => {
    const { app } = setup({
      createWorkspace: jest.fn(async (): Promise<CreateWorkspaceResult> => ({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 0,
        current: 0,
      })),
    });
    const response = await postCreate(app, { name: 'Acme', ...DETAILS_BODY });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: 'plan_limit_reached',
        message: expect.any(String),
        details: { limitKey: 'workspaces.max', limit: 0, current: 0 },
      },
    });
  });
});

describe('GET /api/workspaces/:workspaceId/members', () => {
  it('lists members for an active member of that workspace', async () => {
    const members = [
      {
        id: MEMBER_ID,
        displayName: 'Asha',
        role: WorkspaceRole.OWNER,
        joinedAt: '2026-12-05T10:00:00.000Z',
      },
    ];
    const { app, dependencies } = setup({ listMembers: jest.fn(async () => members) });
    const response = await app.request(`/api/workspaces/${WORKSPACE_ID}/members`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ members });
    expect(dependencies.findMembership).toHaveBeenCalledWith(WORKSPACE_ID, TEST_USER.id);
    expect(dependencies.listMembers).toHaveBeenCalledWith(WORKSPACE_ID);
  });

  it("returns 404 for another workspace and never lists that workspace's members", async () => {
    const { app, dependencies } = setup();
    const response = await app.request(`/api/workspaces/${OTHER_WORKSPACE_ID}/members`);

    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'workspace_not_found'
    );
    expect(dependencies.listMembers).not.toHaveBeenCalled();
  });
});

describe('POST /api/workspaces for an unverified social sign-in', () => {
  it('creates the first workspace for a signed-in user whose email is not verified', async () => {
    const unverifiedSession = async () => ({
      user: { id: TEST_USER.id, name: TEST_USER.name, role: TEST_USER.role, emailVerified: false },
    });
    const { app, dependencies } = setup({
      getSessionUser: createSessionUserReader(unverifiedSession, { requireVerifiedEmail: false }),
    });
    const response = await postCreate(app, { name: 'Acme', ...DETAILS_BODY });

    expect(response.status).toBe(201);
    expect(dependencies.createWorkspace).toHaveBeenCalledTimes(1);
  });
});
