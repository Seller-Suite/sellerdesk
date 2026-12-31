import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import {
  assignConversation,
  readAssignment,
} from '../../../src/modules/inboxAssignment/assignment';
import { AssignmentError } from '../../../src/modules/inboxAssignment/errors';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const conversationId = randomUUID();
const actorMemberId = randomUUID();
const actorUserId = randomUUID();
const teammateId = randomUUID();
const otherId = randomUUID();

const actor = {
  userId: actorUserId,
  memberId: actorMemberId,
  claimedPermissions: ['inbox.read', 'inbox.reply'] as const,
};
const workspaceRow = [{ id: workspaceId }];
const actorRow = (role: string = WorkspaceRole.AGENT) => [{ role }];
const thread = (assigneeMemberId: string | null, assignmentRevision = 4) => [
  { id: conversationId, assigneeMemberId, assignmentRevision },
];
const targetRow = (id: string, role: string = WorkspaceRole.AGENT) => [{ id, role }];
const input = (assigneeMemberId: string | null, expectedAssignmentRevision: number) => ({
  ...actor,
  assigneeMemberId,
  expectedAssignmentRevision,
  conversationId,
});

// Runs the service against queued query results: workspace, actor, thread, the target when one is named, then the update.
function run(results: unknown[], body: ReturnType<typeof input>) {
  const { db, calls } = createFakeDatabase(results);
  return { promise: assignConversation(workspaceId, db, body), calls };
}

describe('readAssignment', () => {
  const readInput = { ...actor, conversationId };

  it('returns the stored handler and revision after a fresh actor check', async () => {
    const { db } = createFakeDatabase([
      actorRow(),
      [{ conversationId, assigneeMemberId: teammateId, assignmentRevision: 3 }],
    ]);
    await expect(readAssignment(workspaceId, db, readInput)).resolves.toEqual({
      conversationId,
      assigneeMemberId: teammateId,
      assignmentRevision: 3,
    });
  });

  it('reads inside a read-only repeatable-read transaction', async () => {
    const { db } = createFakeDatabase([
      actorRow(),
      [{ conversationId, assigneeMemberId: null, assignmentRevision: 0 }],
    ]);
    const transaction = jest.spyOn(db, 'transaction');
    await readAssignment(workspaceId, db, readInput);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  });

  it('reports a conversation outside the workspace as not found', async () => {
    const { db } = createFakeDatabase([actorRow(), []]);
    await expect(readAssignment(workspaceId, db, readInput)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it.each([
    ['an actor row that is gone, rebound, removed or in a suspended workspace', [[]]],
    ['an unknown stored role', [actorRow('viewer')]],
  ])('refuses %s before reading the conversation', async (_label, results) => {
    const { db, calls } = createFakeDatabase(results as unknown[]);
    await expect(readAssignment(workspaceId, db, readInput)).rejects.toMatchObject({
      code: 'actor_unavailable',
    });
    expect(argsOf(calls, 'from')).toHaveLength(1);
  });

  it('refuses when the claimed permissions lack inbox.read', async () => {
    const { db } = createFakeDatabase([actorRow()]);
    await expect(
      readAssignment(workspaceId, db, { ...readInput, claimedPermissions: ['inbox.reply'] })
    ).rejects.toMatchObject({ code: 'actor_unavailable' });
  });

  it('turns a lost lock race into a conflict and lets other failures through', async () => {
    const lost = createFakeDatabase([Object.assign(new Error('x'), { code: '40001' })]);
    await expect(readAssignment(workspaceId, lost.db, readInput)).rejects.toMatchObject({
      code: 'conflict',
    });
    const boom = new Error('plain');
    const other = createFakeDatabase([boom]);
    await expect(readAssignment(workspaceId, other.db, readInput)).rejects.toBe(boom);
  });
});

describe('assignConversation branches', () => {
  it('writes the new handler and returns the stored revision when the expected revision matches', async () => {
    const { promise, calls } = run(
      [workspaceRow, actorRow(), thread(null), targetRow(teammateId), [{ assignmentRevision: 5 }]],
      input(teammateId, 4)
    );
    await expect(promise).resolves.toEqual({
      result: {
        conversationId,
        assigneeMemberId: teammateId,
        assignmentRevision: 5,
        changed: true,
      },
      previousAssigneeMemberId: null,
    });
    expect(argsOf(calls, 'set')[0]![0]).toMatchObject({ assigneeMemberId: teammateId });
  });

  it('skips the write when the conversation already has the requested handler, even with a stale revision', async () => {
    const { promise, calls } = run(
      [workspaceRow, actorRow(), thread(teammateId, 9), targetRow(teammateId)],
      input(teammateId, 0)
    );
    await expect(promise).resolves.toEqual({
      result: {
        conversationId,
        assigneeMemberId: teammateId,
        assignmentRevision: 9,
        changed: false,
      },
      previousAssigneeMemberId: teammateId,
    });
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('refuses a stale revision even when the handler id matches the one the caller saw', async () => {
    const { promise } = run([workspaceRow, actorRow(), thread(otherId, 6)], input(teammateId, 4));
    await expect(promise).rejects.toMatchObject({ code: 'conflict', currentRevision: 6 });
  });

  it.each([
    ['an inactive workspace', [[]], 'actor_unavailable'],
    ['an inactive, rebound or downgraded actor', [workspaceRow, []], 'actor_unavailable'],
    [
      'an actor with an unknown stored role',
      [workspaceRow, actorRow('viewer')],
      'actor_unavailable',
    ],
    ['a missing conversation', [workspaceRow, actorRow(), []], 'not_found'],
    [
      'a removed or foreign target',
      [workspaceRow, actorRow(), thread(null), []],
      'assignee_unavailable',
    ],
  ])('refuses %s', async (_label, results, code) => {
    const { promise } = run(results as unknown[], input(teammateId, 4));
    await expect(promise).rejects.toMatchObject({ code });
  });

  it('refuses an actor whose claimed permissions lack inbox.reply', async () => {
    const { db } = createFakeDatabase([workspaceRow, actorRow()]);
    await expect(
      assignConversation(workspaceId, db, {
        ...input(teammateId, 4),
        claimedPermissions: ['inbox.read'],
      })
    ).rejects.toMatchObject({ code: 'actor_unavailable' });
  });

  it('refuses a target whose stored role is unknown', async () => {
    const { promise } = run(
      [workspaceRow, actorRow(), thread(null), targetRow(teammateId, 'viewer')],
      input(teammateId, 4)
    );
    await expect(promise).rejects.toMatchObject({ code: 'assignee_unavailable' });
  });

  it('unassigns without looking up a target', async () => {
    const { promise, calls } = run(
      [workspaceRow, actorRow(), thread(teammateId), [{ assignmentRevision: 5 }]],
      input(null, 4)
    );
    await expect(promise).resolves.toMatchObject({
      result: { assigneeMemberId: null, changed: true, assignmentRevision: 5 },
      previousAssigneeMemberId: teammateId,
    });
    expect(argsOf(calls, 'set')[0]![0]).toMatchObject({ assigneeMemberId: null });
  });

  it('reports not found if the locked row vanishes before the update returns', async () => {
    const { promise } = run([workspaceRow, actorRow(), thread(teammateId), []], input(null, 4));
    await expect(promise).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('assignConversation lost lock races', () => {
  it.each([
    ['a deadlock reported on the error', Object.assign(new Error('deadlock'), { code: '40P01' })],
    [
      'a serialization failure reported on the error',
      Object.assign(new Error('x'), { code: '40001' }),
    ],
    [
      'a lock timeout wrapped as the cause',
      new Error('query failed', { cause: { code: '55P03' } }),
    ],
  ])('turns %s into a retryable conflict without a revision', async (_label, failure) => {
    const { promise } = run([failure], input(teammateId, 4));
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AssignmentError);
    expect(error).toMatchObject({ code: 'conflict', currentRevision: undefined });
  });

  it.each([
    ['an unrelated database error', Object.assign(new Error('constraint'), { code: '23503' })],
    ['an error with an unrelated cause', new Error('x', { cause: { code: '23505' } })],
    ['an error with a non-object cause', new Error('x', { cause: 'text' })],
    ['an error with no code', new Error('plain')],
  ])('lets %s through unchanged', async (_label, failure) => {
    const { promise } = run([failure], input(teammateId, 4));
    await expect(promise).rejects.toBe(failure);
  });

  it('lets a thrown non-error value through unchanged', async () => {
    const { db } = createFakeDatabase([]);
    jest.spyOn(db, 'transaction').mockRejectedValueOnce('boom');
    await expect(assignConversation(workspaceId, db, input(null, 0))).rejects.toBe('boom');
  });
});
