import { AuditAction, WorkspaceRole } from '@repo/contracts';

import { disconnectWhatsAppChannel } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/disconnect';
import {
  ChannelNotFoundError,
  ConnectForbiddenError,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/errors';
import { argsOf, createFakeDatabase } from '../../../../../utils/fakeDatabase';

const WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const MEMBER = '11111111-2222-4333-8444-555555555555';
const USER = '99999999-8888-4777-8666-555555555555';
const CHANNEL = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const scope = { workspaceId: WORKSPACE, memberId: MEMBER, actorUserId: USER, channelId: CHANNEL };

describe('disconnectWhatsAppChannel', () => {
  it('locks the channel before authorizing, then drops credentials, advances the generation, cancels only open tickets and audits the actor', async () => {
    // lock channel, authorize under lock, delete credentials, update channel, cancel open tickets, audit insert
    const { db, calls } = createFakeDatabase([
      [{ id: CHANNEL, version: 4 }],
      [{ role: WorkspaceRole.OWNER }],
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    await disconnectWhatsAppChannel({ db }, scope);
    expect(argsOf(calls, 'for')).toEqual([['update'], ['share']]);
    const writes = calls
      .map((call) => call.method)
      .filter((method) => ['delete', 'update', 'insert'].includes(method));
    expect(writes).toEqual(['delete', 'update', 'update', 'insert']);
    const [disconnected, cancelled] = argsOf(calls, 'set').map(([value]) => value);
    expect(disconnected).toMatchObject({ status: 'disconnected' });
    // Only still-open tickets are cancelled; a calling_provider or unknown attempt is never given a new status here.
    expect(cancelled).toMatchObject({ status: 'cancelled', failureReason: 'superseded' });
    expect(argsOf(calls, 'values')[0]![0]).toMatchObject({
      workspaceId: WORKSPACE,
      actorUserId: USER,
      actorMemberId: MEMBER,
      action: AuditAction.CHANNEL_DISCONNECTED,
      targetType: 'channel',
      targetId: CHANNEL,
      metadata: { channelType: 'whatsapp' },
    });
  });

  it('reports a missing or non-WhatsApp channel as not found, before authorization or any write', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    await expect(disconnectWhatsAppChannel({ db }, scope)).rejects.toBeInstanceOf(
      ChannelNotFoundError
    );
    expect(calls.map((call) => call.method)).not.toContain('delete');
    expect(calls.map((call) => call.method)).not.toContain('insert');
  });

  it.each([
    ['removed, rebound or in a suspended workspace', []],
    ['demoted to a role without channels.manage', [{ role: WorkspaceRole.AGENT }]],
  ])(
    'refuses an actor who is %s, leaving credentials, channel and tickets untouched',
    async (_name, rows) => {
      const { db, calls } = createFakeDatabase([[{ id: CHANNEL, version: 4 }], rows]);
      await expect(disconnectWhatsAppChannel({ db }, scope)).rejects.toBeInstanceOf(
        ConnectForbiddenError
      );
      const methods = calls.map((call) => call.method);
      expect(methods).not.toContain('delete');
      expect(methods).not.toContain('update');
      expect(methods).not.toContain('insert');
    }
  );
});
