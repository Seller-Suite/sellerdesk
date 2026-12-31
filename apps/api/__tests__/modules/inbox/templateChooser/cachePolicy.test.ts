import { WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';

import { createTemplateChooserRoutes } from '../../../../src/modules/inbox/templateChooser/routes';
import { listApprovedTemplates } from '../../../../src/modules/inbox/templateChooser/queries';

// A guard that never sets a cache header, so only the route's own middleware can supply the policy.
jest.mock('../../../../src/middleware/requireAuth', () => ({
  requireAuth:
    (getSessionUser: (headers: Headers) => Promise<unknown>) =>
    async (
      c: { req: { raw: Request }; set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      const user = await getSessionUser(c.req.raw.headers);
      if (!user) return new Response('{}', { status: 401 });
      c.set('user', user);
      return next();
    },
}));
jest.mock('../../../../src/modules/inbox/templateChooser/queries', () => ({
  listApprovedTemplates: jest.fn(),
}));

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const PAGE = {
  channel: { id: CHANNEL_ID, type: 'whatsapp', status: 'connected' },
  items: [],
  cursor: null,
  languages: [],
  lastSyncedAt: null,
};
const mockedList = jest.mocked(listApprovedTemplates);

describe('Template read cache policy comes from the route, not from a guard', () => {
  // Build the router with a switchable session and membership.
  function build({ session = true, member = true } = {}) {
    return new Hono().route(
      '/',
      createTemplateChooserRoutes({
        db: {} as Database,
        getSessionUser: async () => (session ? { id: 'user', name: 'Seller', role: 'user' } : null),
        findMembership: async () =>
          member ? { memberId: 'member', role: WorkspaceRole.AGENT } : null,
      })
    );
  }
  const path = (query = '') =>
    `/api/workspaces/${WORKSPACE_ID}/inbox/channels/${CHANNEL_ID}/templates${query}`;

  type Case = [string, number, { session?: boolean; member?: boolean }, string, () => void];
  const cases: Case[] = [
    ['200', 200, {}, '', () => mockedList.mockResolvedValue(PAGE as never)],
    ['401', 401, { session: false }, '', () => undefined],
    ['404 workspace (not a member)', 404, { member: false }, '', () => undefined],
    [
      '404 workspace (snapshot recheck)',
      404,
      {},
      '',
      () => mockedList.mockRejectedValue(new Error('workspace_not_found')),
    ],
    [
      '403 (snapshot recheck)',
      403,
      {},
      '',
      () => mockedList.mockRejectedValue(new Error('forbidden')),
    ],
    [
      '404 channel',
      404,
      {},
      '',
      () => mockedList.mockRejectedValue(new Error('channel_not_found')),
    ],
    ['422', 422, {}, '?limit=0', () => undefined],
    ['500', 500, {}, '', () => mockedList.mockRejectedValue(new Error('boom'))],
  ];

  it.each(cases)(
    '%s carries private, no-store',
    async (_label, status, options, query, arrange) => {
      mockedList.mockReset();
      arrange();
      const response = await build(options).request(path(query));
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  );
});
