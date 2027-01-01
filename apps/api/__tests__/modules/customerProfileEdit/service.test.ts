import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus, type Permission } from '@repo/contracts';
import {
  customers,
  inboxConversations,
  inboxContacts,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import {
  readCustomerProfile,
  updateCustomerProfile,
  type CustomerProfileEditCommand,
} from '../../../src/modules/customers/customerProfileEdit';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const customerId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const other = randomUUID();
const permissions: Permission[] = ['inbox.read', 'customers.write'];
const actor = { workspaceId, customerId, memberId, userId, permissions };
const identity = { expectedMemberId: memberId, expectedUserId: userId };
const update = { ...identity, expectedVersion: 3, displayName: 'New Name' };
const original = { displayName: 'Old Name', locationLabel: 'Old location', version: 3 };
const workspace = [{ status: WorkspaceStatus.ACTIVE }];
const membership = [{ role: WorkspaceRole.AGENT }];
const active = [workspace, membership];
const current = [original];
const projection = { workspaceId, customerId, memberId, userId };

function write(
  results: unknown[],
  input: unknown = update,
  overrides: Partial<CustomerProfileEditCommand> = {}
) {
  const { db, calls } = createFakeDatabase(results);
  return { result: updateCustomerProfile(db, { ...actor, input, ...overrides }), calls };
}
function read(
  results: unknown[],
  input: unknown = identity,
  overrides: Partial<CustomerProfileEditCommand> = {}
) {
  const { db, calls } = createFakeDatabase(results);
  return { result: readCustomerProfile(db, { ...actor, input, ...overrides }), calls };
}

describe('Actor-bound customer profile service preconditions', () => {
  it.each([
    { label: 'malformed workspace', override: { workspaceId: 'bad' }, status: 'not_found' },
    { label: 'malformed customer', override: { customerId: 'bad' }, status: 'not_found' },
    { label: 'different actual member', override: { memberId: other }, status: 'not_found' },
    { label: 'different actual user', override: { userId: other }, status: 'not_found' },
    {
      label: 'missing inbox.read',
      override: { permissions: ['customers.write'] as Permission[] },
      status: 'forbidden',
    },
    {
      label: 'missing customers.write',
      override: { permissions: ['inbox.read'] as Permission[] },
      status: 'forbidden',
    },
  ])('refuses $label before accessing profile data', async ({ override, status }) => {
    for (const { result, calls } of [write([], update, override), read([], identity, override)]) {
      await expect(result).resolves.toEqual({ status });
      expect(argsOf(calls, 'from')).toHaveLength(0);
    }
  });

  it('rejects strict body fields independently of the path', async () => {
    const a = write([], { ...update, phoneE164: 'private' });
    const b = read([], { ...identity, expectedVersion: 3 });
    const c = write([], { ...identity, expectedVersion: 3 });
    for (const { result, calls } of [a, b, c]) {
      await expect(result).resolves.toEqual({ status: 'invalid' });
      expect(calls).toHaveLength(0);
    }
  });

  it.each([
    { label: 'absent workspace', rows: [[]], status: 'not_found', reads: 1 },
    {
      label: 'inactive workspace',
      rows: [[{ status: 'suspended' }]],
      status: 'not_found',
      reads: 1,
    },
    { label: 'removed/rebound member', rows: [workspace, []], status: 'not_found', reads: 2 },
    {
      label: 'unknown database role',
      rows: [workspace, [{ role: 'unknown' }]],
      status: 'forbidden',
      reads: 2,
    },
    { label: 'missing/erased customer', rows: [...active, []], status: 'not_found', reads: 3 },
  ])(
    'refuses $label inside the actor-bound read/write transaction',
    async ({ rows, status, reads }) => {
      for (const { result, calls } of [write(rows), read(rows)]) {
        await expect(result).resolves.toEqual({ status });
        expect(argsOf(calls, 'from')).toHaveLength(reads);
        expect(argsOf(calls, 'set')).toHaveLength(0);
      }
    }
  );

  it('returns the exact narrow snapshot in a repeatable-read transaction', async () => {
    const { db, calls } = createFakeDatabase([...active, current]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(readCustomerProfile(db, { ...actor, input: identity })).resolves.toEqual({
      status: 'ok',
      profile: { ...projection, ...original },
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
    });
    expect(argsOf(calls, 'from')).toEqual([[workspaces], [workspaceMembers], [customers]]);
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });
});

describe('Customer profile compare-and-swap and search projection', () => {
  it('refuses a stale expected version without writing', async () => {
    const { result, calls } = write([...active, current], { ...update, expectedVersion: 2 });
    await expect(result).resolves.toEqual({ status: 'conflict' });
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('does not increment version or touch the search projection for a no-op', async () => {
    const { result, calls } = write([...active, current], {
      ...update,
      displayName: ' Old Name ',
      locationLabel: original.locationLabel,
    });
    await expect(result).resolves.toEqual({
      status: 'ok',
      profile: { ...projection, ...original },
    });
    expect(argsOf(calls, 'set')).toHaveLength(0);
    expect(argsOf(calls, 'from')).toHaveLength(3);
  });

  it('clears an explicitly null location without touching linked search projection', async () => {
    const { result, calls } = write([...active, current, [{ id: customerId }]], {
      ...identity,
      expectedVersion: 3,
      locationLabel: null,
    });
    await expect(result).resolves.toEqual({
      status: 'ok',
      profile: { ...projection, ...original, locationLabel: null, version: 4 },
    });
    expect(argsOf(calls, 'update')).toEqual([[customers]]);
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({
      displayName: original.displayName,
      locationLabel: null,
      version: 4,
    });
    expect(argsOf(calls, 'from')).toHaveLength(3);
  });

  it('protects the maximum stored version from overflow but permits an unchanged snapshot', async () => {
    const max = [{ ...original, version: 2147483647 }];
    const blocked = write([...active, max], { ...update, expectedVersion: 2147483647 });
    await expect(blocked.result).resolves.toEqual({ status: 'conflict' });
    expect(argsOf(blocked.calls, 'set')).toHaveLength(0);
    const same = write([...active, max], {
      ...update,
      displayName: original.displayName,
      expectedVersion: 2147483647,
    });
    await expect(same.result).resolves.toMatchObject({
      status: 'ok',
      profile: { version: 2147483647 },
    });
  });

  it('treats a missing CAS write after row lock as a transaction failure', async () => {
    const { result, calls } = write([...active, current, []]);
    await expect(result).rejects.toThrow('Customer profile CAS failed after row lock.');
    expect(argsOf(calls, 'update')).toEqual([[customers]]);
    expect(argsOf(calls, 'from')).toHaveLength(3);
  });

  it('renames an unlinked customer without changing any conversation', async () => {
    const { result, calls } = write([...active, current, [{ id: customerId }], []]);
    await expect(result).resolves.toEqual({
      status: 'ok',
      profile: { ...projection, ...original, displayName: 'New Name', version: 4 },
    });
    expect(argsOf(calls, 'update')).toEqual([[customers]]);
    expect(argsOf(calls, 'from')).toContainEqual([inboxContacts]);
    expect(argsOf(calls, 'from')).not.toContainEqual([inboxConversations]);
  });

  it('locks linked conversations, normalizes only changed public search text and skips unchanged rows', async () => {
    const changedId = randomUUID();
    const unchangedId = randomUUID();
    const noPhoneId = randomUUID();
    const rows = [
      {
        id: unchangedId,
        searchText: 'contact testhandle 12025550999 elodie preview',
        preview: 'Preview',
        name: 'Contact',
        handle: 'testhandle',
        phone: '+1 (202) 555-0999',
      },
      {
        id: changedId,
        searchText: 'old projection',
        preview: 'Preview',
        name: 'Contact',
        handle: 'testhandle',
        phone: '+1 (202) 555-0999',
      },
      {
        id: noPhoneId,
        searchText: 'old projection',
        preview: null,
        name: null,
        handle: null,
        phone: null,
      },
    ];
    const { result, calls } = write(
      [...active, current, [{ id: customerId }], [{ id: other }], rows, [], []],
      { ...update, displayName: 'Élodie' }
    );
    await expect(result).resolves.toMatchObject({
      status: 'ok',
      profile: { displayName: 'Élodie', locationLabel: original.locationLabel, version: 4 },
    });
    expect(argsOf(calls, 'update')).toEqual([
      [customers],
      [inboxConversations],
      [inboxConversations],
    ]);
    const sets = argsOf(calls, 'set').map((x) => x[0]);
    expect(sets[1]).toMatchObject({
      searchText: 'contact testhandle 12025550999 elodie preview',
      version: expect.anything(),
      updatedAt: expect.any(Date),
    });
    expect(sets[2]).toMatchObject({
      searchText: 'elodie',
      version: expect.anything(),
      updatedAt: expect.any(Date),
    });
    for (const value of sets.slice(1))
      expect(Object.keys(value as object).sort()).toEqual(['searchText', 'updatedAt', 'version']);
    expect(argsOf(calls, 'for')).toContainEqual(['update', { of: inboxContacts }]);
    expect(argsOf(calls, 'for')).toContainEqual(['update', { of: inboxConversations }]);
  });

  it('propagates storage or projection failure instead of reporting success', async () => {
    const failure = new Error('storage unavailable');
    await expect(read([failure]).result).rejects.toBe(failure);
    await expect(write([...active, current, [{ id: customerId }], failure]).result).rejects.toBe(
      failure
    );
  });
});
