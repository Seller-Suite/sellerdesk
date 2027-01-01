import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { CORS_ALLOWED_HEADERS, CORS_METHODS } from '../../src/middleware/constants';
import { createBusinessSettingsRoutes } from '../../src/modules/businessSettings/routes';

const ALLOWED_ORIGIN = 'https://app.sellerdesk.test';
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const SETTINGS_PATH = `/api/workspaces/${WORKSPACE_ID}/business-settings`;

/** The real app with the real settings router, a session that never exists, and one allowed browser origin. */
function setupApp() {
  const readBusinessSettings = jest.fn();
  const updateBusinessSettings = jest.fn();
  const businessSettingsRoutes = createBusinessSettingsRoutes({
    getSessionUser: async () => null,
    findMembership: jest.fn(),
    readBusinessSettings,
    updateBusinessSettings,
  });
  const app = createApp({
    corsOrigins: [ALLOWED_ORIGIN],
    authHandler: new Hono(),
    inboxRoutes: new Hono(),
    productRoutes: new Hono(),
    workspaceRoutes: new Hono(),
    businessSettingsRoutes,
  });
  return { app, readBusinessSettings, updateBusinessSettings };
}

/** Sends a browser-style preflight for a cross-origin request. */
function preflight(
  app: ReturnType<typeof setupApp>['app'],
  origin: string,
  method: string,
  headers = 'content-type'
) {
  return app.request(SETTINGS_PATH, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': headers,
    },
  });
}

describe('CORS for the business settings PATCH', () => {
  it('adds PATCH to the allowed methods and nothing else', () => {
    expect(CORS_METHODS).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS']);
    expect(CORS_ALLOWED_HEADERS).toEqual([
      'Content-Type',
      'Idempotency-Key',
      'X-Expected-Member-Id',
      'X-Expected-User-Id',
    ]);
  });

  it('answers the PATCH preflight from a configured origin, with credentials, before any auth or data access', async () => {
    const { app, readBusinessSettings, updateBusinessSettings } = setupApp();
    const response = await preflight(app, ALLOWED_ORIGIN, 'PATCH');
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-allow-methods')?.split(/, */)).toEqual(
      expect.arrayContaining(['GET', 'PATCH', 'PUT', 'POST', 'OPTIONS'])
    );
    expect(response.headers.get('access-control-allow-methods')?.split(/, */)).not.toContain(
      'DELETE'
    );
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      'content-type'
    );
    expect(readBusinessSettings).not.toHaveBeenCalled();
    expect(updateBusinessSettings).not.toHaveBeenCalled();
  });

  it('allows the exact expected member and user scope headers without widening methods, credentials or origins', async () => {
    const { app } = setupApp();
    const headers = 'x-expected-member-id, x-expected-user-id';
    const allowed = await preflight(app, ALLOWED_ORIGIN, 'GET', headers);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    expect(allowed.headers.get('access-control-allow-headers')?.toLowerCase().split(/, */)).toEqual(
      ['content-type', 'idempotency-key', 'x-expected-member-id', 'x-expected-user-id']
    );
    const denied = await preflight(app, 'https://other.example', 'GET', headers);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not widen origins or headers: an unlisted origin gets no allowance and Authorization is not allowed', async () => {
    const { app } = setupApp();
    const stranger = await preflight(app, 'https://other.example', 'PATCH');
    expect(stranger.headers.get('access-control-allow-origin')).toBeNull();

    const allowed = await preflight(app, ALLOWED_ORIGIN, 'PATCH', 'content-type, authorization');
    expect(allowed.headers.get('access-control-allow-headers')?.toLowerCase()).not.toContain(
      'authorization'
    );
  });

  it('still requires a session on the PATCH itself, and the refusal carries the CORS allowance', async () => {
    const { app, updateBusinessSettings } = setupApp();
    const response = await app.request(SETTINGS_PATH, {
      method: 'PATCH',
      headers: { Origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: '2026-12-30T10:15:30.123Z', name: 'x' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(updateBusinessSettings).not.toHaveBeenCalled();
  });
});
