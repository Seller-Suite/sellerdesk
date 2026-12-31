import { WorkspaceRole } from '@repo/contracts';

import {
  authorizeActor,
  cancelOpenAttemptsForChannel,
  consumeAttempt,
  disconnectChannelRow,
  findAttemptForActor,
  findWhatsappChannel,
  finishAttempt,
  hasUnresolvedAttempt,
  insertAttempt,
  isAttemptOwned,
  lockWhatsappChannel,
  recordAttemptChannel,
  supersedeOpenAttempts,
  UNRESOLVED_STATES,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/attempts';
import { argsOf, createFakeDatabase } from '../../../../../utils/fakeDatabase';

const WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const MEMBER = '11111111-2222-4333-8444-555555555555';
const USER = '99999999-8888-4777-8666-555555555555';
const ATTEMPT = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CHANNEL = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const EXPIRES = new Date('2026-12-31T10:00:00.000Z');

const attemptStatusRow = {
  attemptId: ATTEMPT,
  channelType: 'whatsapp',
  status: 'open',
  failureReason: null,
  resultChannelId: null,
  expiresAt: EXPIRES,
};

/** The first argument of the first recorded call with the given method name. */
function firstArg(calls: Parameters<typeof argsOf>[0], method: string) {
  return argsOf(calls, method)[0]![0] as Record<string, unknown>;
}

describe('insertAttempt', () => {
  it('stores a WhatsApp attempt as open for the member and user, with the database clock as expiry, and returns the row', async () => {
    const stored = { id: ATTEMPT, status: 'open' };
    const { db, calls } = createFakeDatabase([[stored]]);
    const values = {
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      actorUserId: USER,
      reconnectChannelId: CHANNEL,
      ticketHash: 'hash',
      returnTarget: 'web' as const,
    };
    await expect(insertAttempt(db, values)).resolves.toBe(stored);
    const written = firstArg(calls, 'values');
    expect(written).toMatchObject({ ...values, channelType: 'whatsapp', status: 'open' });
    expect(written.expiresAt).toBeDefined();
    // Only the hash is stored; the ticket itself never reaches the row.
    expect(Object.keys(written)).not.toContain('ticket');
  });
});

describe('consumeAttempt', () => {
  it('moves one open attempt to calling_provider and returns it', async () => {
    const row = { id: ATTEMPT, actorUserId: USER };
    const { db, calls } = createFakeDatabase([[row]]);
    await expect(consumeAttempt(db, { workspaceId: WORKSPACE, ticketHash: 'hash' })).resolves.toBe(
      row
    );
    const set = firstArg(calls, 'set');
    expect(set).toMatchObject({ status: 'calling_provider' });
    expect(set.consumedAt).toBeDefined();
  });

  it('returns nothing when no row matches, so an unknown, used, expired or actor-less ticket is unusable', async () => {
    const { db } = createFakeDatabase([[]]);
    await expect(
      consumeAttempt(db, { workspaceId: WORKSPACE, ticketHash: 'hash' })
    ).resolves.toBeUndefined();
  });
});

describe('finishAttempt', () => {
  const attempt = { id: ATTEMPT, workspaceId: WORKSPACE };
  const outcome = {
    status: 'failed' as const,
    failureReason: 'forbidden' as const,
    resultChannelId: null,
  };

  it('reports true when it ended the attempt it owned', async () => {
    const { db, calls } = createFakeDatabase([[{ id: ATTEMPT }]]);
    await expect(finishAttempt(db, attempt, outcome)).resolves.toBe(true);
    expect(firstArg(calls, 'set')).toMatchObject(outcome);
  });

  it('reports false when nothing was updated, so a second finish or a lost ownership is a no-op', async () => {
    const { db } = createFakeDatabase([[]]);
    await expect(finishAttempt(db, attempt, outcome)).resolves.toBe(false);
  });
});

describe('findAttemptForActor', () => {
  const scope = {
    workspaceId: WORKSPACE,
    memberId: MEMBER,
    actorUserId: USER,
    attemptId: ATTEMPT,
  };

  it('returns the attempt without the role, from a share-locked read', async () => {
    const { db, calls } = createFakeDatabase([
      [{ ...attemptStatusRow, role: WorkspaceRole.OWNER }],
    ]);
    const found = await findAttemptForActor(db, scope);
    expect(found).toEqual(attemptStatusRow);
    expect(found).not.toHaveProperty('role');
    expect(argsOf(calls, 'for')).toEqual([['share']]);
  });

  it('reads as absent when no row matches: another user, member, workspace, removal or a suspended workspace', async () => {
    const { db } = createFakeDatabase([[]]);
    await expect(findAttemptForActor(db, scope)).resolves.toBeUndefined();
  });

  it('reads as absent when the member no longer holds channels.manage, so a demotion hides the attempt', async () => {
    const { db } = createFakeDatabase([[{ ...attemptStatusRow, role: WorkspaceRole.AGENT }]]);
    await expect(findAttemptForActor(db, scope)).resolves.toBeUndefined();
  });

  it('reads as absent for a role the platform does not know', async () => {
    const { db } = createFakeDatabase([[{ ...attemptStatusRow, role: 'intruder' }]]);
    await expect(findAttemptForActor(db, scope)).resolves.toBeUndefined();
  });
});

describe('findWhatsappChannel', () => {
  it('returns the id of a WhatsApp channel of the workspace', async () => {
    const { db } = createFakeDatabase([[{ id: CHANNEL }]]);
    await expect(findWhatsappChannel(db, WORKSPACE, CHANNEL)).resolves.toEqual({ id: CHANNEL });
  });

  it('returns nothing for a missing channel or one of another type or workspace', async () => {
    const { db } = createFakeDatabase([[]]);
    await expect(findWhatsappChannel(db, WORKSPACE, CHANNEL)).resolves.toBeUndefined();
  });
});

describe('authorizeActor', () => {
  const scope = { workspaceId: WORKSPACE, memberId: MEMBER, actorUserId: USER };

  it('refuses without a user and without touching the database', async () => {
    const { db, calls } = createFakeDatabase([]);
    await expect(authorizeActor(db, { ...scope, actorUserId: null })).resolves.toBe(false);
    expect(calls).toHaveLength(0);
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'allows %s, a role that holds channels.manage',
    async (role) => {
      const { db } = createFakeDatabase([[{ role }]]);
      await expect(authorizeActor(db, scope)).resolves.toBe(true);
    }
  );

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'refuses %s, which lacks channels.manage',
    async (role) => {
      const { db } = createFakeDatabase([[{ role }]]);
      await expect(authorizeActor(db, scope)).resolves.toBe(false);
    }
  );

  it('refuses when no active member row, user binding or active workspace matches, and for an unknown role', async () => {
    const none = createFakeDatabase([[]]);
    await expect(authorizeActor(none.db, scope)).resolves.toBe(false);
    const unknown = createFakeDatabase([[{ role: 'intruder' }]]);
    await expect(authorizeActor(unknown.db, scope)).resolves.toBe(false);
  });

  it('share-locks the rows only when asked', async () => {
    const locked = createFakeDatabase([[{ role: WorkspaceRole.OWNER }]]);
    await authorizeActor(locked.db, { ...scope, lock: true });
    expect(argsOf(locked.calls, 'for')).toEqual([['share']]);
    const plain = createFakeDatabase([[{ role: WorkspaceRole.OWNER }]]);
    await authorizeActor(plain.db, scope);
    expect(argsOf(plain.calls, 'for')).toEqual([]);
  });
});

describe('supersedeOpenAttempts and cancelOpenAttemptsForChannel', () => {
  it('supersedes by cancelling still-open tickets with the superseded reason', async () => {
    const { db, calls } = createFakeDatabase([undefined]);
    await supersedeOpenAttempts(db, { workspaceId: WORKSPACE });
    expect(firstArg(calls, 'set')).toMatchObject({
      status: 'cancelled',
      failureReason: 'superseded',
    });
  });

  it('cancels the open tickets that target a disconnected channel and nothing else', async () => {
    const { db, calls } = createFakeDatabase([undefined]);
    await cancelOpenAttemptsForChannel(db, { workspaceId: WORKSPACE, channelId: CHANNEL });
    expect(argsOf(calls, 'set')).toHaveLength(1);
    expect(firstArg(calls, 'set')).toMatchObject({
      status: 'cancelled',
      failureReason: 'superseded',
    });
  });
});

describe('hasUnresolvedAttempt and UNRESOLVED_STATES', () => {
  it('treats calling_provider and unknown as the states that may still be talking to the provider', () => {
    expect([...UNRESOLVED_STATES]).toEqual(['calling_provider', 'unknown']);
  });

  it('reports true when any such attempt exists and false otherwise', async () => {
    const found = createFakeDatabase([[{ id: ATTEMPT }]]);
    await expect(hasUnresolvedAttempt(found.db, WORKSPACE)).resolves.toBe(true);
    expect(argsOf(found.calls, 'limit')).toEqual([[1]]);
    const none = createFakeDatabase([[]]);
    await expect(hasUnresolvedAttempt(none.db, WORKSPACE)).resolves.toBe(false);
  });
});

describe('recordAttemptChannel and isAttemptOwned', () => {
  const attempt = { id: ATTEMPT, workspaceId: WORKSPACE };

  it('records the created channel only while the attempt still owns the provider call', async () => {
    const owned = createFakeDatabase([[{ id: ATTEMPT }]]);
    await expect(recordAttemptChannel(owned.db, attempt, CHANNEL)).resolves.toBe(true);
    expect(firstArg(owned.calls, 'set')).toMatchObject({ resultChannelId: CHANNEL });
    const lost = createFakeDatabase([[]]);
    await expect(recordAttemptChannel(lost.db, attempt, CHANNEL)).resolves.toBe(false);
  });

  it('reports ownership from a read of a calling_provider attempt', async () => {
    const owned = createFakeDatabase([[{ id: ATTEMPT }]]);
    await expect(isAttemptOwned(owned.db, attempt)).resolves.toBe(true);
    const lost = createFakeDatabase([[]]);
    await expect(isAttemptOwned(lost.db, attempt)).resolves.toBe(false);
  });
});

/** The fake database as the transaction type these two helpers take; the fake stands in for one. */
function asTransaction(db: unknown) {
  return db as Parameters<typeof lockWhatsappChannel>[0];
}

describe('lockWhatsappChannel and disconnectChannelRow', () => {
  it('locks the channel row for update and returns it, or nothing', async () => {
    const channel = { id: CHANNEL, version: 3 };
    const found = createFakeDatabase([[channel]]);
    await expect(lockWhatsappChannel(asTransaction(found.db), WORKSPACE, CHANNEL)).resolves.toBe(
      channel
    );
    expect(argsOf(found.calls, 'for')).toEqual([['update']]);
    const none = createFakeDatabase([[]]);
    await expect(
      lockWhatsappChannel(asTransaction(none.db), WORKSPACE, CHANNEL)
    ).resolves.toBeUndefined();
  });

  it('deletes the credentials, then marks the channel disconnected with a new generation', async () => {
    const { db, calls } = createFakeDatabase([undefined, undefined]);
    await disconnectChannelRow(asTransaction(db), WORKSPACE, CHANNEL);
    const writes = calls.map((call) => call.method).filter((m) => m === 'delete' || m === 'update');
    expect(writes).toEqual(['delete', 'update']);
    const set = firstArg(calls, 'set');
    expect(set).toMatchObject({ status: 'disconnected' });
    expect(set.version).toBeDefined();
  });
});
