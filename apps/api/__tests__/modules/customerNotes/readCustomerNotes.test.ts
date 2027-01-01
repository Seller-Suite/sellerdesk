import { randomUUID } from 'node:crypto';

import { CUSTOMER_NOTES_PAGE_SIZE, permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { customerNotes, customers, workspaceMembers } from '@repo/database';

import {
  readCustomerNotes,
  verifyCustomerNotesScope,
} from '../../../src/modules/customerNotes/readCustomerNotes';
import type { ReadCustomerNotesRequest } from '../../../src/modules/customerNotes/types';
import {
  decodeCustomerNotesCursor,
  encodeCustomerNotesCursor,
} from '../../../src/modules/customerNotes/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const customerId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const itemId = randomUUID();
const stamp = '2027-01-01T00:00:00.000Z';
const scope: ReadCustomerNotesRequest = {
  workspaceId,
  customerId,
  memberId,
  userId,
  role: WorkspaceRole.ADMIN,
  permissions: permissionsForRole(WorkspaceRole.ADMIN),
  body: { expectedMemberId: memberId, expectedUserId: userId },
};
const actor = [{ role: WorkspaceRole.ADMIN }];
const customer = [{ id: customerId }];
const note = {
  id: itemId,
  body: 'TEST-ONLY customer note',
  createdAt: new Date(stamp),
  updatedAt: new Date(stamp),
};

describe('private notes read-only database boundary', () => {
  it('preserves the existing canonical base64url cursor wire format', () => {
    const position = { workspaceId, customerId, id: itemId, createdAt: stamp };
    const legacy = Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
    expect(encodeCustomerNotesCursor(position)).toBe(legacy);
    expect(decodeCustomerNotesCursor(legacy, scope)).toEqual(position);
    expect(decodeCustomerNotesCursor(`${legacy}=`, scope)).toBeNull();
    expect(decodeCustomerNotesCursor(legacy, { ...scope, workspaceId: randomUUID() })).toBeNull();
  });

  it('reads actor, customer and notes in a single bounded read-only snapshot', async () => {
    const { db, calls } = createFakeDatabase([actor, customer, [note]]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(readCustomerNotes(db, scope)).resolves.toEqual({
      workspaceId,
      customerId,
      memberId,
      items: [{ ...note, createdAt: stamp, updatedAt: stamp }],
      nextCursor: null,
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers], [customers], [customerNotes]]);
    expect(argsOf(calls, 'limit')).toEqual([[1], [1], [CUSTOMER_NOTES_PAGE_SIZE + 1]]);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'update')).toHaveLength(0);
    expect(argsOf(calls, 'delete')).toHaveLength(0);
  });

  it('returns the scoped last position only when an extra row proves another page', async () => {
    const rows = Array.from({ length: CUSTOMER_NOTES_PAGE_SIZE + 1 }, () => ({
      ...note,
      id: randomUUID(),
    }));
    const first = createFakeDatabase([actor, customer, rows]);
    const result = await readCustomerNotes(first.db, scope);
    expect(result.items).toHaveLength(CUSTOMER_NOTES_PAGE_SIZE);
    expect(result.items.at(-1)?.id).toBe(rows[CUSTOMER_NOTES_PAGE_SIZE - 1]?.id);
    expect(result.nextCursor).not.toBeNull();
    expect(decodeCustomerNotesCursor(result.nextCursor!, scope)).toEqual({
      workspaceId,
      customerId,
      id: result.items.at(-1)?.id,
      createdAt: stamp,
    });
    const next = createFakeDatabase([actor, customer, [rows.at(-1)]]);
    const nextPage = await readCustomerNotes(next.db, {
      ...scope,
      body: { ...scope.body, cursor: result.nextCursor! },
    });
    expect(nextPage.items).toHaveLength(1);
    expect(nextPage.items[0]?.id).toBe(rows.at(-1)?.id);
    expect(nextPage.nextCursor).toBeNull();
    expect(argsOf(next.calls, 'from')).toHaveLength(3);
  });

  it.each([
    ['invalid identity', { ...scope, userId: 'not-a-uuid' }],
    ['invalid role claim', { ...scope, role: 'unknown' as WorkspaceRole }],
    ['missing permission', { ...scope, permissions: [] }],
  ] as const)('refuses %s before opening a database snapshot', async (_label, request) => {
    const { db, calls } = createFakeDatabase([]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(readCustomerNotes(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
    expect(transaction).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['invalid body', { ...scope.body, unexpected: true }, 'invalid'],
    ['foreign member', { ...scope.body, expectedMemberId: randomUUID() }, 'workspace'],
    ['foreign user', { ...scope.body, expectedUserId: randomUUID() }, 'workspace'],
    ['malformed cursor', { ...scope.body, cursor: 'not-valid-json' }, 'invalid'],
    [
      'cross-customer cursor',
      {
        ...scope.body,
        cursor: encodeCustomerNotesCursor({
          workspaceId,
          customerId: randomUUID(),
          id: itemId,
          createdAt: stamp,
        }),
      },
      'invalid',
    ],
  ] as const)('refuses %s before opening a database snapshot', async (_label, body, kind) => {
    const { db, calls } = createFakeDatabase([]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(readCustomerNotes(db, { ...scope, body })).rejects.toMatchObject({ kind });
    expect(transaction).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['missing member', [], 'workspace'],
    ['unrecognized member role', [{ role: 'unknown' }], 'forbidden'],
    ['changed member role', [{ role: WorkspaceRole.AGENT }], 'forbidden'],
  ] as const)('refuses %s without reading customer or notes', async (_label, rows, kind) => {
    const { db, calls } = createFakeDatabase([rows]);
    await expect(readCustomerNotes(db, scope)).rejects.toMatchObject({ kind });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers]]);
  });

  it('refuses an absent or erased customer without reading notes', async () => {
    const { db, calls } = createFakeDatabase([actor, []]);
    await expect(readCustomerNotes(db, scope)).rejects.toMatchObject({ kind: 'not_found' });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers], [customers]]);
  });

  it('checks the actor and customer again without reading any notes', async () => {
    const { db, calls } = createFakeDatabase([actor, customer]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(verifyCustomerNotesScope(db, scope)).resolves.toBeUndefined();
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers], [customers]]);
    const afterErasure = createFakeDatabase([actor, []]);
    await expect(verifyCustomerNotesScope(afterErasure.db, scope)).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(argsOf(afterErasure.calls, 'from')).toEqual([[workspaceMembers], [customers]]);
  });

  it('propagates an unrelated database failure instead of inventing an empty page', async () => {
    const failure = new Error('TEST-ONLY database unavailable');
    const { db } = createFakeDatabase([actor, customer, failure]);
    await expect(readCustomerNotes(db, scope)).rejects.toBe(failure);
  });
});
