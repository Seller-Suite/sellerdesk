import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { readAssignmentRoster } from '../../../src/modules/inboxAssignment/assignment';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const conversationId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const teammateId = randomUUID();
const input = {
  userId,
  memberId,
  conversationId,
  claimedPermissions: ['inbox.read', 'members.view'] as const,
};
const actor = [{ role: WorkspaceRole.AGENT }];
const conversation = [{ id: conversationId }];
const joinedAt = new Date('2026-05-01T10:00:00.000Z');
const teammate = {
  id: teammateId,
  displayName: 'Teammate',
  role: WorkspaceRole.MODERATOR,
  joinedAt,
};
const me = { id: memberId, displayName: 'Seller', role: WorkspaceRole.AGENT, joinedAt };

describe('Bound assignment roster service', () => {
  it('reads actor, conversation and minimal active members in one bounded read-only snapshot', async () => {
    const { db, calls } = createFakeDatabase([
      actor,
      conversation,
      [teammate, { ...teammate, id: randomUUID(), role: 'unknown' }, me],
    ]);
    const transaction = jest.spyOn(db, 'transaction');
    await expect(readAssignmentRoster(workspaceId, db, input)).resolves.toEqual([
      { ...teammate, joinedAt: joinedAt.toISOString() },
      { ...me, joinedAt: joinedAt.toISOString() },
    ]);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(argsOf(calls, 'from')).toHaveLength(3);
    expect(argsOf(calls, 'limit')).toEqual([[200]]);
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it.each([
    { claim: ['inbox.read'] as const },
    { claim: ['members.view'] as const },
    { claim: [] as const },
  ])('requires both claimed read permissions, received $claim', async ({ claim }) => {
    const { db, calls } = createFakeDatabase([actor]);
    await expect(
      readAssignmentRoster(workspaceId, db, { ...input, claimedPermissions: claim })
    ).rejects.toMatchObject({ code: 'actor_unavailable' });
    expect(argsOf(calls, 'from')).toHaveLength(1);
  });

  it.each([{ actorRows: [] }, { actorRows: [{ role: 'unknown' }] }])(
    'refuses absent or unknown actor $actorRows',
    async ({ actorRows }) => {
      const { db, calls } = createFakeDatabase([actorRows]);
      await expect(readAssignmentRoster(workspaceId, db, input)).rejects.toMatchObject({
        code: 'actor_unavailable',
      });
      expect(argsOf(calls, 'from')).toHaveLength(1);
    }
  );

  it('does not read roster for an unavailable conversation', async () => {
    const { db, calls } = createFakeDatabase([actor, []]);
    await expect(readAssignmentRoster(workspaceId, db, input)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(argsOf(calls, 'from')).toHaveLength(2);
  });

  it('fails closed if the bounded roster does not include the current actor', async () => {
    const { db } = createFakeDatabase([actor, conversation, [teammate]]);
    await expect(readAssignmentRoster(workspaceId, db, input)).rejects.toMatchObject({
      code: 'actor_unavailable',
    });
  });

  it.each([
    Object.assign(new Error('serialization'), { code: '40001' }),
    new Error('lock', { cause: { code: '55P03' } }),
  ])('maps retryable transaction failures to a conflict', async (failure) => {
    const { db } = createFakeDatabase([failure]);
    await expect(readAssignmentRoster(workspaceId, db, input)).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('preserves an unrelated storage failure', async () => {
    const failure = new Error('storage unavailable');
    const { db } = createFakeDatabase([actor, conversation, failure]);
    await expect(readAssignmentRoster(workspaceId, db, input)).rejects.toBe(failure);
  });
});
