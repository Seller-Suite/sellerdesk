import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';

import { createCustomerNotesRoutes } from '../../../src/modules/customerNotes/routes';
import { CustomerNotesError } from '../../../src/modules/customerNotes/errors';
import {
  decodeCustomerNotesCursor,
  encodeCustomerNotesCursor,
} from '../../../src/modules/customerNotes/utils';

const workspaceId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const customerId = randomUUID();
const itemId = randomUUID();
const path = `/api/workspaces/${workspaceId}/inbox/customers/${customerId}/notes/actor-bound`;
const body = { expectedMemberId: memberId, expectedUserId: userId };
const stamp = '2027-01-01T00:00:00.000Z';
const page = {
  workspaceId,
  customerId,
  memberId,
  items: [{ id: itemId, body: 'TEST-ONLY staff secret', createdAt: stamp, updatedAt: stamp }],
  nextCursor: null,
};

function mount() {
  const getSessionUser = jest.fn(async () => ({
    id: userId,
    role: 'user',
    name: 'Synthetic member',
  }));
  const findMembership = jest.fn(async () => ({
    memberId,
    role: WorkspaceRole.ADMIN,
    currency: 'INR' as const,
  }));
  const readNotes = jest.fn(async () => page);
  const verifyScope = jest.fn(async () => undefined);
  const app = createCustomerNotesRoutes({ getSessionUser, findMembership, readNotes, verifyScope });
  const post = (value: unknown = body, url = path) =>
    app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
  return { app, post, getSessionUser, findMembership, readNotes, verifyScope };
}

it('binds the live actor and customer and returns only an uncached strict page', async () => {
  const m = mount();
  const result = await m.post();
  expect(result.status).toBe(200);
  expect(result.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await result.json()).toEqual(page);
  expect(m.readNotes).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId,
      memberId,
      customerId,
      userId,
      role: WorkspaceRole.ADMIN,
      body,
    })
  );
  expect(m.verifyScope).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId, customerId, memberId, userId })
  );
  expect(m.getSessionUser).toHaveBeenCalledTimes(2);
  expect(m.findMembership).toHaveBeenCalledTimes(2);
  expect((await m.app.request(path.replace('/actor-bound', ''), { method: 'GET' })).status).toBe(
    404
  );
});

it('rejects mismatched actors, query terms, write fields and malformed JSON before reading', async () => {
  const m = mount();
  const requests = [
    m.post({ ...body, expectedMemberId: randomUUID() }),
    m.post({ ...body, expectedUserId: randomUUID() }),
    m.post(body, path + '?cursor=private'),
    m.post({ ...body, body: 'TEST-ONLY write' }),
    m.app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    }),
  ];
  for (const [index, response] of (await Promise.all(requests)).entries()) {
    expect(response.status).toBe([404, 404, 422, 422, 400][index]);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('TEST-ONLY');
  }
  expect(m.readNotes).not.toHaveBeenCalled();
});

it('does not return the private snapshot after customer or member/session retirement', async () => {
  const erased = mount();
  erased.verifyScope.mockRejectedValueOnce(new CustomerNotesError('not_found'));
  const a = await erased.post();
  expect(a.status).toBe(404);
  expect(await a.text()).not.toContain(page.items[0]!.body);

  const demoted = mount();
  demoted.findMembership.mockResolvedValueOnce({
    memberId,
    role: WorkspaceRole.ADMIN,
    currency: 'INR',
  });
  demoted.findMembership.mockResolvedValueOnce({
    memberId,
    role: WorkspaceRole.AGENT,
    currency: 'INR',
  });
  const b = await demoted.post();
  expect(b.status).toBe(403);
  expect(await b.text()).not.toContain(page.items[0]!.body);

  const lost = mount();
  lost.getSessionUser.mockResolvedValueOnce({ id: userId, role: 'user', name: 'Synthetic member' });
  lost.getSessionUser.mockResolvedValueOnce({
    id: randomUUID(),
    role: 'user',
    name: 'Synthetic rival',
  });
  const c = await lost.post();
  expect(c.status).toBe(401);
  expect(await c.text()).not.toContain(page.items[0]!.body);
});

it('encodes only scoped position and rejects malformed/noncanonical or cross-customer cursors', () => {
  const value = { workspaceId, customerId, id: itemId, createdAt: stamp };
  const cursor = encodeCustomerNotesCursor(value);
  expect(cursor.length).toBeLessThanOrEqual(256);
  expect(decodeCustomerNotesCursor(cursor, value)).toEqual(value);
  expect(decodeCustomerNotesCursor(cursor, { workspaceId, customerId: randomUUID() })).toBeNull();
  expect(decodeCustomerNotesCursor(cursor + '=', value)).toBeNull();
  expect(decodeCustomerNotesCursor('not-valid-json', value)).toBeNull();
});

it('rejects non-JSON input, an oversized request, and an invalid customer path before reading', async () => {
  const m = mount();
  const wrongType = await m.app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body),
  });
  const oversized = await m.post({ ...body, cursor: 'x'.repeat(700) });
  const wrongPath = await m.post(body, path.replace(customerId, 'not-a-customer'));
  for (const [result, expected] of [
    [wrongType, 400],
    [oversized, 413],
    [wrongPath, 404],
  ] as const) {
    expect(result.status).toBe(expected);
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await result.text()).not.toContain(page.items[0]!.body);
  }
  expect(m.readNotes).not.toHaveBeenCalled();
  expect(m.verifyScope).not.toHaveBeenCalled();
});

it.each([
  ['workspace', 404],
  ['forbidden', 403],
  ['invalid', 422],
  ['not_found', 404],
] as const)('preserves the %s service refusal without private data', async (kind, status) => {
  const m = mount();
  m.readNotes.mockRejectedValueOnce(new CustomerNotesError(kind));
  const result = await m.post();
  expect(result.status).toBe(status);
  expect(result.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await result.text()).not.toContain(page.items[0]!.body);
  expect(m.verifyScope).not.toHaveBeenCalled();
});

it('withholds a page when the final membership read returns a different member', async () => {
  const m = mount();
  m.findMembership
    .mockResolvedValueOnce({ memberId, role: WorkspaceRole.ADMIN, currency: 'INR' })
    .mockResolvedValueOnce({
      memberId: randomUUID(),
      role: WorkspaceRole.ADMIN,
      currency: 'INR',
    });
  const result = await m.post();
  expect(result.status).toBe(404);
  expect(result.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await result.text()).not.toContain(page.items[0]!.body);
  expect(m.readNotes).toHaveBeenCalledTimes(1);
  expect(m.verifyScope).toHaveBeenCalledTimes(1);
  expect(m.getSessionUser).toHaveBeenCalledTimes(1);
});

it('does not accept a structurally valid cursor for another workspace or a noncanonical encoding', () => {
  const value = { workspaceId, customerId, id: itemId, createdAt: stamp };
  const cursor = encodeCustomerNotesCursor(value);
  expect(decodeCustomerNotesCursor(cursor, { workspaceId: randomUUID(), customerId })).toBeNull();
  expect(decodeCustomerNotesCursor('x'.repeat(257), value)).toBeNull();
  expect(decodeCustomerNotesCursor('A', value)).toBeNull();
  const noncanonical = Buffer.from(JSON.stringify(value, null, 2), 'utf8').toString('base64url');
  expect(decodeCustomerNotesCursor(noncanonical, value)).toBeNull();
});
