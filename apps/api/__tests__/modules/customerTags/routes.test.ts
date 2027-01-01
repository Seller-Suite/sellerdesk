import {
  API_ERROR_CODES,
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  CUSTOMER_TAG_VERSION_CONFLICT,
  permissionsForRole,
  WorkspaceRole,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { HTTPException } from 'hono/http-exception';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../../src/middleware/types';
import { CustomerTagError } from '../../../src/modules/customerTags/errors';
import { createCustomerTagsRoutes } from '../../../src/modules/customerTags/routes';
import {
  addCustomerTag,
  listCustomerTags,
  listWorkspaceTags,
  removeCustomerTag,
} from '../../../src/modules/customerTags/service';

jest.mock('../../../src/modules/customerTags/service');
const listWorkspace = jest.mocked(listWorkspaceTags);
const listCustomer = jest.mocked(listCustomerTags);
const add = jest.mocked(addCustomerTag);
const remove = jest.mocked(removeCustomerTag);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = { workspaceId: uuid(1), memberId: uuid(2), userId: uuid(3) };
const customerId = uuid(4);
const tag = { id: uuid(5), name: 'TEST-ONLY PRIVATE TAG' };
const user = { id: actor.userId, name: 'TEST-ONLY user', role: 'user' };
const membership = { memberId: actor.memberId, role: WorkspaceRole.AGENT };
const serviceActor = { ...actor, permissions: permissionsForRole(membership.role) };
const db = {} as Database;
const prefix = `/api/workspaces/${actor.workspaceId}/inbox`;
const workspacePath = `${prefix}/customer-tags`;
const customerPath = `${prefix}/customers/${customerId}/tags`;
const removePath = `${customerPath}/${tag.id}`;
const headers = {
  [CUSTOMER_TAG_MEMBER_HEADER]: actor.memberId,
  [CUSTOMER_TAG_USER_HEADER]: actor.userId,
  'content-type': 'application/json',
};
const addInput = { expectedCustomerVersion: 1, tag: { kind: 'name' as const, name: 'VIP' } };
const removeInput = { expectedCustomerVersion: 1 };
const workspacePage = { actor, items: [tag], nextCursor: null };
const assignedPage = { ...workspacePage, customerId, customerVersion: 1 };
const receipt = {
  actor,
  customerId,
  customerVersion: 2,
  tag,
  state: 'linked' as const,
  changed: true,
};

/** Real staged router, auth/header/body middleware and validators. Only service and auth lookup are stubbed. */
function setup(writesEnabled?: boolean) {
  const getSessionUser = jest
    .fn<ReturnType<SessionUserReader>, Parameters<SessionUserReader>>()
    .mockResolvedValue(user);
  const findMembership = jest
    .fn<ReturnType<WorkspaceMembershipFinder>, Parameters<WorkspaceMembershipFinder>>()
    .mockResolvedValue(membership);
  const app = createCustomerTagsRoutes({ db, getSessionUser, findMembership, writesEnabled });
  return { app, getSessionUser, findMembership };
}
function post(app: ReturnType<typeof setup>['app'], body: unknown = addInput) {
  return app.request(customerPath, { method: 'POST', headers, body: JSON.stringify(body) });
}
function del(app: ReturnType<typeof setup>['app'], body: unknown = removeInput) {
  return app.request(removePath, { method: 'DELETE', headers, body: JSON.stringify(body) });
}

async function refusal(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.json();
  expect(body).toMatchObject({ error: { code } });
  expect(JSON.stringify(body)).not.toContain(tag.name);
}

beforeEach(() => {
  jest.resetAllMocks();
  listWorkspace.mockResolvedValue(workspacePage);
  listCustomer.mockResolvedValue(assignedPage);
  add.mockResolvedValue(receipt);
  remove.mockResolvedValue({ ...receipt, state: 'unlinked' });
});

describe('customer-tag route actor, validation and outcome boundaries', () => {
  it('returns only typed scoped pages and retires no-store responses against the same actor', async () => {
    const h = setup();
    const workspace = await h.app.request(`${workspacePath}?cursor=opaque`, { headers });
    expect(workspace.status).toBe(200);
    expect(workspace.headers.get('cache-control')).toBe('private, no-store');
    expect(await workspace.json()).toEqual(workspacePage);
    expect(listWorkspace).toHaveBeenCalledWith(db, { actor: serviceActor, cursor: 'opaque' });
    const customer = await h.app.request(customerPath, { headers });
    expect(customer.status).toBe(200);
    expect(await customer.json()).toEqual(assignedPage);
    expect(customer.headers.get('cache-control')).toBe('private, no-store');
    expect(listCustomer).toHaveBeenCalledWith(db, {
      actor: serviceActor,
      customerId,
      cursor: undefined,
    });
    expect(h.findMembership).toHaveBeenCalledTimes(4);
    expect(h.findMembership).toHaveBeenCalledWith(actor.workspaceId, actor.userId);
    expect(h.getSessionUser).toHaveBeenCalledTimes(4);
  });

  it.each<Record<string, string>>([
    {},
    { ...headers, [CUSTOMER_TAG_MEMBER_HEADER]: uuid(9) },
    { ...headers, [CUSTOMER_TAG_USER_HEADER]: uuid(9) },
    { ...headers, [CUSTOMER_TAG_USER_HEADER]: 'invalid' },
  ])('rejects missing, spoofed or malformed actor headers before service', async (claimed) => {
    const h = setup(true);
    await refusal(
      await h.app.request(customerPath, { headers: claimed }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    expect(listCustomer).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated and nonmember reads before releasing any data', async () => {
    const signedOut = setup();
    signedOut.getSessionUser.mockResolvedValue(null);
    await refusal(
      await signedOut.app.request(workspacePath, { headers }),
      401,
      API_ERROR_CODES.UNAUTHORIZED
    );
    const nonmember = setup();
    nonmember.findMembership.mockResolvedValue(null);
    await refusal(
      await nonmember.app.request(workspacePath, { headers }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    expect(listWorkspace).not.toHaveBeenCalled();
  });

  it('rejects noncanonical cursor and unexpected query fields for both reads', async () => {
    const h = setup();
    await refusal(
      await h.app.request(`${workspacePath}?cursor=bad%3D`, { headers }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    await refusal(
      await h.app.request(`${customerPath}?name=private`, { headers }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(listWorkspace).not.toHaveBeenCalled();
    expect(listCustomer).not.toHaveBeenCalled();
  });

  it('keeps both mutations default-off before any service invocation', async () => {
    const h = setup();
    await refusal(await post(h.app), 503, API_ERROR_CODES.SERVICE_UNAVAILABLE);
    await refusal(await del(h.app), 503, API_ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('validates exact mutation bodies and rejects oversized payloads before invoking the service', async () => {
    const h = setup(true);
    await refusal(
      await post(h.app, { expectedCustomerVersion: 0, tag: addInput.tag }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    await refusal(
      await del(h.app, { expectedCustomerVersion: 1, extra: 'private' }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    const body = JSON.stringify({ ...addInput, tag: { kind: 'name', name: 'x'.repeat(5000) } });
    for (const [path, method] of [
      [customerPath, 'POST'],
      [removePath, 'DELETE'],
    ]) {
      await refusal(
        await h.app.request(path!, {
          method,
          headers: { ...headers, 'content-length': String(body.length) },
          body,
        }),
        413,
        API_ERROR_CODES.PAYLOAD_TOO_LARGE
      );
    }
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('uses exact bound actor/customer/tag and parsed bodies on both writes without replay', async () => {
    const h = setup(true);
    const linked = await post(h.app, { ...addInput, tag: { kind: 'name', name: ' VIP ' } });
    expect(linked.status).toBe(200);
    expect(linked.headers.get('cache-control')).toBe('private, no-store');
    expect(await linked.json()).toEqual(receipt);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(db, { actor: serviceActor, customerId, input: addInput });
    const removed = await del(h.app);
    expect(removed.status).toBe(200);
    expect(removed.headers.get('cache-control')).toBe('private, no-store');
    expect(await removed.json()).toEqual({ ...receipt, state: 'unlinked' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(
      db,
      { actor: serviceActor, customerId, input: removeInput },
      tag.id
    );
    expect(h.getSessionUser).toHaveBeenCalledTimes(6);
  });

  it('refuses a retired session before starting either mutation', async () => {
    const first = setup(true);
    first.getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    await refusal(await post(first.app), 401, API_ERROR_CODES.UNAUTHORIZED);
    const second = setup(true);
    second.getSessionUser
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce({ ...user, id: uuid(9) });
    await refusal(await del(second.app), 401, API_ERROR_CODES.UNAUTHORIZED);
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('withholds a completed read on session retirement or replacement membership', async () => {
    const retired = setup();
    retired.getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    await refusal(
      await retired.app.request(workspacePath, { headers }),
      401,
      API_ERROR_CODES.UNAUTHORIZED
    );
    expect(listWorkspace).toHaveBeenCalledTimes(1);
    const replaced = setup();
    replaced.findMembership
      .mockResolvedValueOnce(membership)
      .mockResolvedValueOnce({ ...membership, memberId: uuid(9) });
    await refusal(
      await replaced.app.request(customerPath, { headers }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    expect(listCustomer).toHaveBeenCalledTimes(1);
  });

  it('withholds completed mutation receipts when membership disappears or has an invalid role', async () => {
    const removed = setup(true);
    removed.findMembership.mockResolvedValueOnce(membership).mockResolvedValueOnce(null);
    await refusal(await post(removed.app), 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND);
    expect(add).toHaveBeenCalledTimes(1);
    const invalid = setup(true);
    invalid.findMembership
      .mockResolvedValueOnce(membership)
      .mockResolvedValueOnce({ ...membership, role: 'invalid' as WorkspaceRole });
    await refusal(await del(invalid.app), 403, API_ERROR_CODES.FORBIDDEN);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['version_conflict', 409, CUSTOMER_TAG_VERSION_CONFLICT],
    ['not_found', 404, API_ERROR_CODES.NOT_FOUND],
    ['forbidden', 403, API_ERROR_CODES.FORBIDDEN],
    ['validation_failed', 422, API_ERROR_CODES.VALIDATION_FAILED],
  ] as const)('maps service %s to a private safe refusal', async (kind, status, code) => {
    const h = setup(true);
    add.mockRejectedValueOnce(new CustomerTagError(kind));
    await refusal(await post(h.app), status, code);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('does not release unexpected errors or HTTP exception details', async () => {
    const h = setup();
    listWorkspace.mockRejectedValueOnce(new Error(tag.name));
    await refusal(
      await h.app.request(workspacePath, { headers }),
      500,
      API_ERROR_CODES.INTERNAL_ERROR
    );
    listCustomer.mockRejectedValueOnce(new HTTPException(418, { message: tag.name }));
    await refusal(await h.app.request(customerPath, { headers }), 418, 'http_error');
  });
});
