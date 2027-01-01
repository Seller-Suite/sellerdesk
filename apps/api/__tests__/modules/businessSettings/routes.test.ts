import {
  API_ERROR_CODES,
  permissionsForRole,
  WorkspaceRole,
  type BusinessSettings,
} from '@repo/contracts';
import { Hono } from 'hono';

import { createBusinessSettingsRoutes } from '../../../src/modules/businessSettings/routes';
import type {
  BusinessSettingsDependencies,
  ReadBusinessSettingsResult,
  UpdateBusinessSettingsResult,
} from '../../../src/modules/businessSettings/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const OTHER_WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const VERSION = '2026-12-30T10:15:30.123Z';
const PATH = `/api/workspaces/${WORKSPACE_ID}/business-settings`;

const SETTINGS: BusinessSettings = {
  workspaceId: WORKSPACE_ID,
  name: 'Asha Crafts',
  timezone: 'Asia/Kolkata',
  category: 'Fashion',
  country: 'IN',
  currency: 'INR',
  description: null,
  websiteUrl: null,
  taxId: 'SYNTHETIC-TAX-ID',
  companyEmail: 'owner@example.test',
  version: VERSION,
  lockedFields: ['country', 'currency'],
  readiness: { orderCurrencySupported: true, taxIdProvided: true, companyEmailProvided: true },
};

/** Mounts the routes with stubbed dependencies; the caller holds `role` in the test workspace. */
function setup(
  role: WorkspaceRole = WorkspaceRole.OWNER,
  overrides: Partial<BusinessSettingsDependencies> = {}
) {
  const dependencies = {
    getSessionUser: jest.fn(async () => TEST_USER),
    findMembership: jest.fn(async (workspaceId: string) =>
      workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null
    ),
    readBusinessSettings: jest.fn(async (): Promise<ReadBusinessSettingsResult> => ({
      status: 'ok',
      settings: SETTINGS,
    })),
    updateBusinessSettings: jest.fn(async (): Promise<UpdateBusinessSettingsResult> => ({
      status: 'updated',
      settings: { ...SETTINGS, name: 'Asha Studio', version: '2026-12-30T10:16:00.000Z' },
      changedFields: ['name'],
    })),
    ...overrides,
  };
  const app = new Hono().route('/', createBusinessSettingsRoutes(dependencies));
  return { app, dependencies };
}

/** Sends a JSON PATCH to the settings route. */
function patch(app: ReturnType<typeof setup>['app'], body: unknown, path = PATH) {
  return app.request(path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('business settings routes: access', () => {
  it('answers 401 without a session and never reaches the database', async () => {
    const { app, dependencies } = setup(WorkspaceRole.OWNER, { getSessionUser: async () => null });
    expect((await app.request(PATH)).status).toBe(401);
    expect((await patch(app, { expectedVersion: VERSION, name: 'x' })).status).toBe(401);
    expect(dependencies.readBusinessSettings).not.toHaveBeenCalled();
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
  });

  it('answers 404 for a workspace the caller does not belong to, so existence does not leak', async () => {
    const { app, dependencies } = setup();
    const otherPath = `/api/workspaces/${OTHER_WORKSPACE_ID}/business-settings`;
    const read = await app.request(otherPath);
    expect(read.status).toBe(404);
    expect((await read.json()).error.code).toBe(API_ERROR_CODES.WORKSPACE_NOT_FOUND);
    expect((await patch(app, { expectedVersion: VERSION, name: 'x' }, otherPath)).status).toBe(404);
    expect(dependencies.readBusinessSettings).not.toHaveBeenCalled();
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
  });

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'answers 403 forbidden to a %s on read and update, without reading or writing',
    async (role) => {
      const { app, dependencies } = setup(role);
      const read = await app.request(PATH);
      expect(read.status).toBe(403);
      expect((await read.json()).error.code).toBe(API_ERROR_CODES.FORBIDDEN);
      expect((await patch(app, { expectedVersion: VERSION, name: 'x' })).status).toBe(403);
      expect(dependencies.readBusinessSettings).not.toHaveBeenCalled();
      expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
    }
  );

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])('lets a %s read and update', async (role) => {
    const { app } = setup(role);
    expect((await app.request(PATH)).status).toBe(200);
    expect((await patch(app, { expectedVersion: VERSION, name: 'Asha Studio' })).status).toBe(200);
  });
});

describe('business settings routes: read', () => {
  it('returns the settings, marked private and uncacheable', async () => {
    const { app, dependencies } = setup();
    const response = await app.request(PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ settings: SETTINGS, actorMemberId: MEMBER_ID });
    expect(dependencies.readBusinessSettings).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      actorUserId: TEST_USER.id,
      actorMemberId: MEMBER_ID,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
    });
  });

  it('does not release a read receipt after the original member was replaced', async () => {
    let memberships = 0;
    const { app } = setup(WorkspaceRole.OWNER, {
      findMembership: async () => ({
        memberId: ++memberships === 1 ? MEMBER_ID : OTHER_WORKSPACE_ID,
        role: WorkspaceRole.OWNER,
      }),
    });
    const response = await app.request(PATH);
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC-TAX-ID');
  });

  it('does not release a read receipt after the original session ends', async () => {
    let sessions = 0;
    const { app } = setup(WorkspaceRole.OWNER, {
      getSessionUser: async () => (++sessions === 1 ? TEST_USER : null),
    });
    const response = await app.request(PATH);
    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC-TAX-ID');
  });

  it('answers 404 when the fresh check says the caller is no longer a member', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      readBusinessSettings: async () => ({ status: 'not_found' }),
    });
    const response = await app.request(PATH);
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.WORKSPACE_NOT_FOUND);
  });

  it('answers 403 when the fresh check says the role lost the permission, and sends no settings', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      readBusinessSettings: async () => ({ status: 'forbidden' }),
    });
    const response = await app.request(PATH);
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC-TAX-ID');
  });
});

describe('business settings routes: update', () => {
  it('passes the checked workspace, the actor and the parsed body to the updater', async () => {
    const { app, dependencies } = setup();
    const response = await patch(app, {
      expectedVersion: VERSION,
      name: '  Asha Studio ',
      taxId: '',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await response.json()).settings.name).toBe('Asha Studio');
    expect(dependencies.updateBusinessSettings).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      actorUserId: TEST_USER.id,
      actorMemberId: MEMBER_ID,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      input: { expectedVersion: VERSION, name: 'Asha Studio', taxId: null },
    });
  });

  it('narrows a write to the asserted current member without passing a client actor into the updater', async () => {
    const { app, dependencies } = setup();
    const response = await patch(app, {
      expectedVersion: VERSION,
      expectedMemberId: MEMBER_ID.toUpperCase(),
      name: 'Asha Studio',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ actorMemberId: MEMBER_ID });
    expect(dependencies.updateBusinessSettings).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      actorUserId: TEST_USER.id,
      actorMemberId: MEMBER_ID,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      input: { expectedVersion: VERSION, name: 'Asha Studio' },
    });
  });

  it('refuses a mismatching asserted membership before the transaction without exposing settings', async () => {
    const { app, dependencies } = setup();
    const response = await patch(app, {
      expectedVersion: VERSION,
      expectedMemberId: OTHER_WORKSPACE_ID,
      name: 'Must not apply',
    });
    expect(response.status).toBe(404);
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC-TAX-ID');
  });

  it('refuses an ended original session before the write transaction', async () => {
    let sessions = 0;
    const { app, dependencies } = setup(WorkspaceRole.OWNER, {
      getSessionUser: async () => (++sessions === 1 ? TEST_USER : null),
    });
    const response = await patch(app, {
      expectedVersion: VERSION,
      expectedMemberId: MEMBER_ID,
      name: 'Must not apply',
    });
    expect(response.status).toBe(401);
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
  });

  it('withholds a write receipt after a replacement membership even if the original transaction finished', async () => {
    let memberships = 0;
    const { app, dependencies } = setup(WorkspaceRole.OWNER, {
      findMembership: async () => ({
        memberId: ++memberships === 1 ? MEMBER_ID : OTHER_WORKSPACE_ID,
        role: WorkspaceRole.OWNER,
      }),
    });
    const response = await patch(app, {
      expectedVersion: VERSION,
      expectedMemberId: MEMBER_ID,
      name: 'Original transaction',
    });
    expect(dependencies.updateBusinessSettings).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain('SYNTHETIC-TAX-ID');
  });

  it('returns the unchanged settings for a no-op change', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      updateBusinessSettings: async () => ({ status: 'unchanged', settings: SETTINGS }),
    });
    const response = await patch(app, { expectedVersion: VERSION, name: 'Asha Crafts' });
    expect(response.status).toBe(200);
    expect((await response.json()).settings.version).toBe(VERSION);
  });

  it('answers 409 settings_version_conflict for a stale version', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      updateBusinessSettings: async () => ({ status: 'conflict' }),
    });
    const response = await patch(app, { expectedVersion: VERSION, name: 'Asha Studio' });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.SETTINGS_VERSION_CONFLICT);
  });

  it('answers 403 when the fresh check at write time says the role lost the permission', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      updateBusinessSettings: async () => ({ status: 'forbidden' }),
    });
    const response = await patch(app, { expectedVersion: VERSION, name: 'x' });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.FORBIDDEN);
  });

  it('answers 404 when the row disappears during the update', async () => {
    const { app } = setup(WorkspaceRole.OWNER, {
      updateBusinessSettings: async () => ({ status: 'not_found' }),
    });
    expect((await patch(app, { expectedVersion: VERSION, name: 'x' })).status).toBe(404);
  });

  it('answers 400 malformed_request for a body that is not JSON, before validation', async () => {
    const { app, dependencies } = setup();
    const response = await patch(app, '{not json');
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.MALFORMED_REQUEST);
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing version', { name: 'Asha' }],
    ['an empty change', { expectedVersion: VERSION }],
    ['a currency change', { expectedVersion: VERSION, currency: 'USD' }],
    ['a country change', { expectedVersion: VERSION, country: 'US' }],
    ['a tax rate', { expectedVersion: VERSION, taxRateBps: 1800 }],
    [
      'a workspace id in the body',
      { expectedVersion: VERSION, name: 'x', workspaceId: OTHER_WORKSPACE_ID },
    ],
    ['an invalid email', { expectedVersion: VERSION, companyEmail: 'nope' }],
  ])('answers 422 validation_failed for %s and never writes', async (_label, body) => {
    const { app, dependencies } = setup();
    const response = await patch(app, body);
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(dependencies.updateBusinessSettings).not.toHaveBeenCalled();
  });
});
