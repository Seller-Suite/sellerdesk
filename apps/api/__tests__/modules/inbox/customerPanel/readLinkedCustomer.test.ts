import {
  ChannelType,
  permissionsForRole,
  WorkspaceRole,
  type CustomerDirectoryDetail,
} from '@repo/contracts';
import type { Database } from '@repo/database';

import { readLinkedCustomer } from '../../../../src/modules/inbox/customerPanel/readLinkedCustomer';
import { authorizeInboxActor } from '../../../../src/modules/inbox/repository';
import { readCustomerDirectoryDetailInSnapshot } from '../../../../src/modules/customers/directory';

jest.mock('../../../../src/modules/inbox/repository', () => ({ authorizeInboxActor: jest.fn() }));
jest.mock('../../../../src/modules/customers/directory', () => ({
  readCustomerDirectoryDetailInSnapshot: jest.fn(),
}));
const actor = jest.mocked(authorizeInboxActor);
const directory = jest.mocked(readCustomerDirectoryDetailInSnapshot);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const request = {
  workspaceId: uuid(1),
  userId: uuid(2),
  memberId: uuid(3),
  sessionId: uuid(4),
  sessionToken: 'fixture-only',
  conversationId: uuid(5),
  customerId: uuid(6),
  permissions: permissionsForRole(WorkspaceRole.AGENT),
};
const profile: CustomerDirectoryDetail = {
  customerId: request.customerId,
  displayName: 'Fixture',
  phoneLast4: '1234',
  channels: [ChannelType.WHATSAPP],
  customerSince: '2026-01-01T00:00:00.000Z',
  tags: [],
  orders: null,
};
function setup(rows: unknown[][]) {
  const where = jest.fn(async () => rows.shift());
  type Query = { from: () => Query; innerJoin: () => Query; where: typeof where };
  const query: Query = {
    from: jest.fn((): Query => query),
    innerJoin: jest.fn((): Query => query),
    where,
  };
  const tx = { select: jest.fn(() => query) };
  const transaction = jest.fn(async (fn: (value: unknown) => unknown, _config: unknown) => fn(tx));
  const db = { transaction } as unknown as Database;
  return { db, tx, where, transaction };
}
beforeEach(() => {
  actor.mockReset().mockResolvedValue({ role: WorkspaceRole.AGENT, joinedAt: new Date(0) });
  directory.mockReset().mockResolvedValue(profile);
});
describe('linked summary snapshot orchestration', () => {
  it('authorizes exact actor first, verifies session and link, then projects in same read-only transaction and rechecks expiry', async () => {
    const { db, tx, where, transaction } = setup([
      [{ id: request.sessionId }],
      [{ id: request.customerId }],
      [{ id: request.sessionId }],
    ]);
    const result = await readLinkedCustomer(db, request);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(actor).toHaveBeenCalledWith(
      request.workspaceId,
      tx,
      { memberId: request.memberId, actorUserId: request.userId, permissions: request.permissions },
      'inbox.read',
      { lock: false }
    );
    expect(where).toHaveBeenCalledTimes(3);
    expect(directory).toHaveBeenCalledWith(tx, request);
    expect(actor.mock.invocationCallOrder[0]!).toBeLessThan(where.mock.invocationCallOrder[0]!);
    expect(where.mock.invocationCallOrder[1]!).toBeLessThan(directory.mock.invocationCallOrder[0]!);
    expect(directory.mock.invocationCallOrder[0]!).toBeLessThan(where.mock.invocationCallOrder[2]!);
    expect(result).toEqual({
      workspaceId: request.workspaceId,
      userId: request.userId,
      memberId: request.memberId,
      sessionId: request.sessionId,
      conversationId: request.conversationId,
      customer: profile,
    });
  });
  it('refuses changed exact grants before any projection', async () => {
    const { db, where } = setup([]);
    await expect(
      readLinkedCustomer(db, { ...request, permissions: ['inbox.read'] })
    ).rejects.toThrow('forbidden');
    expect(where).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();
  });
  it('refuses missing session or linked customer before projection', async () => {
    await expect(readLinkedCustomer(setup([[]]).db, request)).rejects.toThrow('unauthorized');
    await expect(
      readLinkedCustomer(setup([[{ id: request.sessionId }], []]).db, request)
    ).rejects.toThrow('not_found');
    expect(directory).not.toHaveBeenCalled();
  });
  it('refuses expiry after projection instead of releasing private answer', async () => {
    await expect(
      readLinkedCustomer(
        setup([[{ id: request.sessionId }], [{ id: request.customerId }], []]).db,
        request
      )
    ).rejects.toThrow('unauthorized');
    expect(directory).toHaveBeenCalledTimes(1);
  });
});
