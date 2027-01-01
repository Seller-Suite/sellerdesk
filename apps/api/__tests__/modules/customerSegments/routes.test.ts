import { WorkspaceRole, permissionsForRole } from '@repo/contracts';

import { createCustomerSegmentRoutes } from '../../../src/modules/customerSegments/routes';
import { CustomerSegmentError } from '../../../src/modules/customerSegments/errors';
import type {
  CustomerSegmentSearcher,
  CustomerSegmentTagsLister,
} from '../../../src/modules/customerSegments/types';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const user = { id: '11111111-1111-4111-8111-111111111111', name: 'TEST-ONLY User', role: 'user' };
const TAG_ID = '22222222-2222-4222-8222-222222222222';
const BASE = `/api/workspaces/${WORKSPACE_ID}/customer-segments`;
const tagsResult = { items: [], nextCursor: null };
const searchResult = {
  tag: { tagId: TAG_ID, name: 'TEST-ONLY VIP' },
  matchingCount: 0,
  items: [],
  nextCursor: null,
};

/** Mounts the actual routes with injectable authorization and services; no database is involved. */
function setup({ signedIn = true, member = true } = {}) {
  const listTags = jest
    .fn<ReturnType<CustomerSegmentTagsLister>, Parameters<CustomerSegmentTagsLister>>()
    .mockResolvedValue(tagsResult);
  const searchSegment = jest
    .fn<ReturnType<CustomerSegmentSearcher>, Parameters<CustomerSegmentSearcher>>()
    .mockResolvedValue(searchResult);
  const routes = createCustomerSegmentRoutes({
    getSessionUser: async () => (signedIn ? user : null),
    findMembership: async () =>
      member ? { memberId: MEMBER_ID, role: WorkspaceRole.AGENT } : null,
    listTags,
    searchSegment,
  });
  return { routes, listTags, searchSegment };
}

/** Sends one JSON POST as the typed client does. */
function send(
  routes: ReturnType<typeof setup>['routes'],
  path: 'tags' | 'search',
  body: unknown,
  { url = `${BASE}/${path}`, contentType = 'application/json' as string | null } = {}
) {
  return routes.request(url, {
    method: 'POST',
    headers: contentType ? { 'content-type': contentType } : {},
    body:
      typeof body === 'string'
        ? body
        : JSON.stringify({ expectedMemberId: MEMBER_ID, ...(body as Record<string, unknown>) }),
  });
}

describe('customer segmentation routes', () => {
  it('binds both reads to the current workspace, member, session and claimed permissions, never cached', async () => {
    const { routes, listTags, searchSegment } = setup();
    const caller = {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: user.id,
      permissions: permissionsForRole(WorkspaceRole.AGENT),
    };

    const tags = await send(routes, 'tags', { cursor: 'abc_-1' });
    expect(tags.status).toBe(200);
    expect(tags.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await tags.json()).toEqual(tagsResult);
    expect(listTags).toHaveBeenCalledWith({
      ...caller,
      body: { expectedMemberId: MEMBER_ID, cursor: 'abc_-1' },
    });

    const search = await send(routes, 'search', { tagId: TAG_ID, search: '  Test  ' });
    expect(search.status).toBe(200);
    expect(search.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await search.json()).toEqual(searchResult);
    expect(searchSegment).toHaveBeenCalledWith({
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID, search: 'Test' },
    });
  });

  it.each(['tags', 'search'] as const)(
    'does not return a private %s page after the session or membership changes',
    async (path) => {
      const body = path === 'tags' ? {} : { tagId: TAG_ID };
      for (const changed of ['session', 'actor', 'membership', 'replacement'] as const) {
        let returned = false;
        const getSessionUser = jest.fn(async () => {
          if (!returned) return user;
          if (changed === 'session') return null;
          if (changed === 'actor') return { ...user, id: TAG_ID };
          return user;
        });
        const findMembership = jest.fn(async () => {
          if (returned && changed === 'membership') return null;
          return {
            memberId: returned && changed === 'replacement' ? TAG_ID : MEMBER_ID,
            role: WorkspaceRole.AGENT,
          };
        });
        const routes = createCustomerSegmentRoutes({
          getSessionUser,
          findMembership,
          listTags: async () => {
            returned = true;
            return {
              items: [{ tagId: TAG_ID, name: 'SECRET-ONLY TAG', customerCount: 5 }],
              nextCursor: null,
            };
          },
          searchSegment: async () => {
            returned = true;
            return { ...searchResult, tag: { ...searchResult.tag, name: 'SECRET-ONLY TAG' } };
          },
        });
        const response = await send(routes, path, body);
        expect(response.status).toBe(403);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(JSON.stringify(await response.json())).not.toContain('SECRET-ONLY TAG');
        expect(getSessionUser).toHaveBeenCalledTimes(2);
      }
    }
  );

  it.each(['tags', 'search'] as const)(
    'refuses the %s page when session changes while the final membership lookup is held',
    async (path) => {
      for (const finalUser of [null, { ...user, id: TAG_ID }]) {
        let session: typeof user | null = user;
        let lookupCount = 0;
        let started!: () => void;
        let release!: () => void;
        const lookupStarted = new Promise<void>((resolve) => {
          started = resolve;
        });
        const pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        const getSessionUser = jest.fn(async () => session);
        const findMembership = jest.fn(async () => {
          lookupCount += 1;
          if (lookupCount === 2) {
            started();
            await pending;
          }
          return { memberId: MEMBER_ID, role: WorkspaceRole.AGENT };
        });
        const routes = createCustomerSegmentRoutes({
          getSessionUser,
          findMembership,
          listTags: async () => ({
            items: [{ tagId: TAG_ID, name: 'SECRET-ONLY TAG', customerCount: 5 }],
            nextCursor: null,
          }),
          searchSegment: async () => ({
            ...searchResult,
            tag: { ...searchResult.tag, name: 'SECRET-ONLY TAG' },
          }),
        });
        const responsePromise = send(routes, path, path === 'tags' ? {} : { tagId: TAG_ID });
        await lookupStarted;
        session = finalUser;
        release();
        const response = await responsePromise;
        expect(response.status).toBe(403);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(JSON.stringify(await response.json())).not.toContain('SECRET-ONLY TAG');
        expect(getSessionUser).toHaveBeenCalledTimes(3);
        expect(findMembership).toHaveBeenCalledTimes(2);
      }
    }
  );

  it('requires an exact previously proved member and refuses a mismatched current actor before either service', async () => {
    const { routes, listTags, searchSegment } = setup();
    for (const path of ['tags', 'search'] as const) {
      const body = path === 'tags' ? {} : { tagId: TAG_ID };
      const missing = await send(routes, path, { ...body, expectedMemberId: undefined });
      expect(missing.status).toBe(422);
      const changed = await send(routes, path, { ...body, expectedMemberId: TAG_ID });
      expect(changed.status).toBe(403);
      expect(changed.headers.get('Cache-Control')).toBe('private, no-store');
      expect(JSON.stringify(await changed.json())).not.toContain(TAG_ID);
    }
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated caller and a non-member before any service call', async () => {
    const anonymous = setup({ signedIn: false });
    const stranger = setup({ member: false });
    for (const { routes, listTags, searchSegment } of [anonymous, stranger]) {
      const results = [
        await send(routes, 'tags', {}),
        await send(routes, 'search', { tagId: TAG_ID }),
      ];
      for (const response of results) {
        expect([401, 403, 404]).toContain(response.status);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      }
      expect(listTags).not.toHaveBeenCalled();
      expect(searchSegment).not.toHaveBeenCalled();
    }
    expect((await send(anonymous.routes, 'tags', {})).status).toBe(401);
  });

  it('refuses any query string unread, even a valid body', async () => {
    const { routes, listTags, searchSegment } = setup();
    for (const [path, body] of [
      ['tags', {}],
      ['search', { tagId: TAG_ID }],
    ] as const) {
      const response = await send(routes, path, body, { url: `${BASE}/${path}?tagId=${TAG_ID}` });
      expect(response.status).toBe(422);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    }
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('rejects a non-JSON content type, malformed JSON, an oversized body and invalid bodies', async () => {
    const { routes, listTags, searchSegment } = setup();
    expect((await send(routes, 'tags', {}, { contentType: 'text/plain' })).status).toBe(400);
    expect((await send(routes, 'tags', {}, { contentType: null })).status).toBe(400);
    expect((await send(routes, 'search', '{not json')).status).toBe(400);
    expect((await send(routes, 'search', { tagId: TAG_ID, pad: 'x'.repeat(5000) })).status).toBe(
      413
    );
    for (const body of [
      {},
      { tagId: 'nope' },
      { tagId: TAG_ID, search: 'ab' },
      { tagId: [TAG_ID] },
    ]) {
      expect((await send(routes, 'search', body)).status).toBe(422);
    }
    expect((await send(routes, 'tags', { tagId: TAG_ID })).status).toBe(422);
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('maps typed service refusals to non-leaking errors and rethrows anything else', async () => {
    const { routes, listTags, searchSegment } = setup();
    listTags.mockRejectedValueOnce(new CustomerSegmentError('forbidden'));
    expect((await send(routes, 'tags', {})).status).toBe(403);
    searchSegment.mockRejectedValueOnce(new CustomerSegmentError('not_found'));
    const missing = await send(routes, 'search', { tagId: TAG_ID });
    expect(missing.status).toBe(404);
    expect(JSON.stringify(await missing.json())).not.toContain(TAG_ID);
    searchSegment.mockRejectedValueOnce(new CustomerSegmentError('validation_failed'));
    expect((await send(routes, 'search', { tagId: TAG_ID })).status).toBe(422);
    searchSegment.mockRejectedValueOnce(new Error('database exploded at secret-host'));
    const crashed = await Promise.resolve(send(routes, 'search', { tagId: TAG_ID })).then(
      (response: Response) => response.status,
      () => 'threw'
    );
    expect([500, 'threw']).toContain(crashed);
  });

  it('exposes no route other than the two POST reads', async () => {
    const { routes } = setup();
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['tags', 'search']) {
        const response = await routes.request(`${BASE}/${path}`, { method });
        expect(response.status).toBe(404);
      }
    }
    expect((await send(routes, 'tags', {}, { url: `${BASE}/export` })).status).toBe(404);
  });
});
