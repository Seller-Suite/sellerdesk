import { WorkspaceRole } from '@repo/contracts';

import {
  completeWhatsAppConnect,
  readConnectAttempt,
  startWhatsAppConnect,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/service';
import {
  ChannelNotFoundError,
  ConnectAttemptInvalidError,
  ConnectForbiddenError,
  ConnectUnresolvedError,
  GatewayError,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/errors';
import { hashConnectTicket } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/ticket';
import type {
  DiscoveredNumber,
  WhatsAppConnectDependencies,
  WhatsAppConnectGateway,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/types';
import { createConnectUrlBuilder } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/urls';
import { argsOf, createFakeDatabase, type RecordedCall } from '../../../../../utils/fakeDatabase';

const WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const MEMBER = '11111111-2222-4333-8444-555555555555';
const USER = '99999999-8888-4777-8666-555555555555';
const ATTEMPT = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CHANNEL = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const WABA = '111111111111111';
const PHONE = '222222222222222';
const TICKET = 'T'.repeat(43);
const EXPIRES = new Date('2026-12-31T10:00:00.000Z');
const WEB_BASE_URL = 'https://app.sellerdesk.example';
const APP_SCHEME = 'sellerdesk';

const OWNER = [{ role: WorkspaceRole.OWNER }];
const OWNED = [{ id: ATTEMPT }];
const NOTHING: unknown[] = [];

const attemptRow = {
  id: ATTEMPT,
  workspaceId: WORKSPACE,
  memberId: MEMBER,
  actorUserId: USER,
  reconnectChannelId: null as string | null,
  returnTarget: 'web' as const,
  expiresAt: EXPIRES,
};
const input = { ticket: TICKET, code: 'synthetic-ok', wabaId: WABA, phoneNumberId: PHONE };

/** The settings of every `set(...)` call, in order, so a test can see exactly what was written. */
function sets(calls: RecordedCall[]) {
  return argsOf(calls, 'set').map(([value]) => value as Record<string, unknown>);
}

/** The values of every `values(...)` call, in order. */
function inserted(calls: RecordedCall[]) {
  return argsOf(calls, 'values').map(([value]) => value as Record<string, unknown>);
}

/** Everything the service wrote, as text, so a test can prove a secret never reached a stored value. */
function writtenText(calls: RecordedCall[]) {
  const plain = (_key: string, value: unknown) =>
    value && typeof value === 'object' && 'queryChunks' in value ? 'sql' : value;
  return JSON.stringify([...sets(calls), ...inserted(calls)], plain);
}

type MockedGateway = WhatsAppConnectGateway & {
  [Step in keyof WhatsAppConnectGateway]: WhatsAppConnectGateway[Step] & jest.Mock;
};

/** A gateway whose every step succeeds with a healthy, subscribed number; a test replaces the step it wants to break. */
function createGateway(
  overrides: Partial<WhatsAppConnectGateway> = {},
  number?: Partial<DiscoveredNumber>
) {
  const discovered: DiscoveredNumber = {
    wabaId: WABA,
    phoneNumberId: PHONE,
    verifiedName: 'Priya Sarees',
    displayPhoneNumber: '+91 99999 99999',
    isCoexistence: false,
    ...number,
  };
  const gateway = {
    exchangeCode: jest.fn(async () => ({ accessToken: 'synthetic-token', tokenExpiresAt: null })),
    discoverNumber: jest.fn(async () => discovered),
    subscribeApp: jest.fn(async () => undefined),
    readSubscriptions: jest.fn(async () => ['messages']),
    readHealth: jest.fn(async () => ({ status: 'CONNECTED', qualityRating: 'GREEN' })),
    ...overrides,
  };
  return gateway as unknown as MockedGateway;
}

/** Wires the service to a queued fake database, a gateway and a credential writer that record what they are given. */
function build(queue: unknown[], gateway = createGateway()) {
  const { db, calls } = createFakeDatabase(queue);
  const credentials = { write: jest.fn(async () => undefined) };
  const deps = {
    db,
    gateway,
    credentials,
    webBaseUrl: WEB_BASE_URL,
    appScheme: APP_SCHEME,
    urls: createConnectUrlBuilder({ webBaseUrl: WEB_BASE_URL, appScheme: APP_SCHEME }),
  } as WhatsAppConnectDependencies & { urls: ReturnType<typeof createConnectUrlBuilder> };
  return {
    deps,
    calls,
    gateway,
    credentials,
    complete: (override: Partial<typeof input> = {}) =>
      completeWhatsAppConnect(deps, { workspaceId: WORKSPACE, input: { ...input, ...override } }),
  };
}

/** Number of provider steps a gateway was asked for. */
function providerCalls(gateway: ReturnType<typeof createGateway>) {
  return [
    gateway.exchangeCode,
    gateway.discoverNumber,
    gateway.subscribeApp,
    gateway.readSubscriptions,
    gateway.readHealth,
  ].reduce((total, step) => total + step.mock.calls.length, 0);
}

describe('startWhatsAppConnect', () => {
  const actor = { workspaceId: WORKSPACE, memberId: MEMBER, actorUserId: USER };

  it('stores only the ticket hash, binds the member and user, and returns a setup link whose fragment holds the ticket', async () => {
    const { deps, calls } = build([undefined, OWNER, undefined, NOTHING, [attemptRow]]);
    const result = await startWhatsAppConnect(deps, {
      ...actor,
      input: { returnTarget: 'web' },
    });
    const url = new URL(result.setupUrl);
    const fragment = new URLSearchParams(url.hash.slice(1));
    expect(url.search).toBe('');
    expect(fragment.get('workspaceId')).toBe(WORKSPACE);
    const ticket = fragment.get('ticket')!;
    const [row] = inserted(calls);
    expect(row).toMatchObject({
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      actorUserId: USER,
      reconnectChannelId: null,
      returnTarget: 'web',
      ticketHash: hashConnectTicket(ticket),
    });
    expect(JSON.stringify(row)).not.toContain(ticket);
    expect(result.attemptId).toBe(ATTEMPT);
    expect(result.expiresAt).toBe(EXPIRES.toISOString());
  });

  it('takes the per-workspace lock, authorizes under lock, then supersedes earlier open tickets before inserting', async () => {
    const { deps, calls } = build([undefined, OWNER, undefined, NOTHING, [attemptRow]]);
    await startWhatsAppConnect(deps, { ...actor, input: { returnTarget: 'native' } });
    const order = calls.map((call) => call.method);
    expect(order.indexOf('execute')).toBeLessThan(order.indexOf('for'));
    expect(argsOf(calls, 'for')).toEqual([['share']]);
    expect(sets(calls)[0]).toMatchObject({ status: 'cancelled', failureReason: 'superseded' });
    expect(order.indexOf('update')).toBeLessThan(order.indexOf('insert'));
  });

  it('records the channel a reconnect targets after proving it is a WhatsApp channel of the workspace', async () => {
    const { deps, calls } = build([
      undefined,
      OWNER,
      [{ id: CHANNEL }],
      undefined,
      NOTHING,
      [attemptRow],
    ]);
    await startWhatsAppConnect(deps, {
      ...actor,
      input: { returnTarget: 'web', reconnectChannelId: CHANNEL },
    });
    expect(inserted(calls)[0]).toMatchObject({ reconnectChannelId: CHANNEL });
  });

  it('refuses a user who is no longer an authorized member, before anything is written', async () => {
    const { deps, calls } = build([undefined, NOTHING]);
    await expect(
      startWhatsAppConnect(deps, { ...actor, input: { returnTarget: 'web' } })
    ).rejects.toBeInstanceOf(ConnectForbiddenError);
    expect(calls.map((call) => call.method)).not.toContain('insert');
    expect(calls.map((call) => call.method)).not.toContain('update');
  });

  it('refuses a role without channels.manage even if the session claims otherwise', async () => {
    const { deps } = build([undefined, [{ role: WorkspaceRole.AGENT }]]);
    await expect(
      startWhatsAppConnect(deps, { ...actor, input: { returnTarget: 'web' } })
    ).rejects.toBeInstanceOf(ConnectForbiddenError);
  });

  it('refuses a reconnect to a channel that is not a WhatsApp channel of this workspace', async () => {
    const { deps, calls } = build([undefined, OWNER, NOTHING]);
    await expect(
      startWhatsAppConnect(deps, {
        ...actor,
        input: { returnTarget: 'web', reconnectChannelId: CHANNEL },
      })
    ).rejects.toBeInstanceOf(ChannelNotFoundError);
    expect(calls.map((call) => call.method)).not.toContain('insert');
  });

  it('waits while an earlier attempt may still be talking to the provider, and inserts nothing', async () => {
    const { deps, calls } = build([undefined, OWNER, undefined, [{ id: 'earlier' }]]);
    await expect(
      startWhatsAppConnect(deps, { ...actor, input: { returnTarget: 'web' } })
    ).rejects.toBeInstanceOf(ConnectUnresolvedError);
    expect(calls.map((call) => call.method)).not.toContain('insert');
  });
});

describe('readConnectAttempt', () => {
  const scope = { workspaceId: WORKSPACE, memberId: MEMBER, actorUserId: USER, attemptId: ATTEMPT };
  const status = {
    attemptId: ATTEMPT,
    channelType: 'whatsapp',
    status: 'unknown',
    failureReason: 'provider_unconfirmed',
    resultChannelId: CHANNEL,
    expiresAt: EXPIRES,
  };

  it('returns the status with a serialized expiry and no role', async () => {
    const { deps } = build([[{ ...status, role: WorkspaceRole.OWNER }]]);
    await expect(readConnectAttempt(deps, scope)).resolves.toEqual({
      ...status,
      expiresAt: EXPIRES.toISOString(),
    });
  });

  it('reads as not found when the snapshot does not prove the same actor, member and permission', async () => {
    const { deps } = build([NOTHING]);
    await expect(readConnectAttempt(deps, scope)).rejects.toThrow('not_found');
  });
});

describe('completeWhatsAppConnect: before any provider call', () => {
  it('refuses a ticket that is unknown, used, expired, for another workspace, or has no recorded user, with no provider call', async () => {
    const run = build([NOTHING]);
    await expect(run.complete()).rejects.toBeInstanceOf(ConnectAttemptInvalidError);
    expect(providerCalls(run.gateway)).toBe(0);
    expect(run.credentials.write).not.toHaveBeenCalled();
  });

  it('consumes the ticket by its hash only', async () => {
    const run = build([NOTHING]);
    await run.complete().catch(() => undefined);
    expect(sets(run.calls)[0]).toMatchObject({ status: 'calling_provider' });
    expect(writtenText(run.calls)).not.toContain(TICKET);
  });

  it('gives the attempt up as forbidden, calling nothing, when the starting user was removed, rebound or demoted', async () => {
    const run = build([[attemptRow], NOTHING, OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      attemptId: ATTEMPT,
      status: 'failed',
      failureReason: 'forbidden',
    });
    expect(providerCalls(run.gateway)).toBe(0);
    expect(sets(run.calls)[1]).toMatchObject({ status: 'failed', failureReason: 'forbidden' });
  });

  it('gives the attempt up as superseded when the channel being reconnected no longer exists', async () => {
    const run = build([[{ ...attemptRow, reconnectChannelId: CHANNEL }], OWNER, NOTHING, OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'superseded',
    });
    expect(providerCalls(run.gateway)).toBe(0);
  });

  it('claims nothing when someone else already resolved the attempt', async () => {
    const run = build([[attemptRow], NOTHING, NOTHING]);
    await expect(run.complete()).rejects.toBeInstanceOf(ConnectAttemptInvalidError);
  });

  it('returns the web or native return link from the attempt itself, never from the request', async () => {
    const run = build([[{ ...attemptRow, returnTarget: 'native' }], NOTHING, OWNED]);
    const result = await run.complete();
    expect(result.returnUrl).toBe(
      `${APP_SCHEME}://connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`
    );
  });
});

describe('completeWhatsAppConnect: code exchange and number lookup', () => {
  const beforeProvider = [[attemptRow], OWNER];

  it('records a definitive refusal of the code as failed', async () => {
    const gateway = createGateway({
      exchangeCode: jest.fn(async () => {
        throw new GatewayError('rejected');
      }),
    });
    const run = build([...beforeProvider, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'provider_rejected',
    });
    expect(gateway.discoverNumber).not.toHaveBeenCalled();
    expect(gateway.subscribeApp).not.toHaveBeenCalled();
  });

  it('records a timeout as unknown, not failed, because the provider may have acted', async () => {
    const gateway = createGateway({
      exchangeCode: jest.fn(async () => {
        throw new GatewayError('timeout');
      }),
    });
    const run = build([...beforeProvider, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'provider_timeout',
    });
  });

  it('records any other exception during the lookup as unknown with an unconfirmed reason', async () => {
    const gateway = createGateway({
      discoverNumber: jest.fn(async () => {
        throw new Error('socket hang up');
      }),
    });
    const run = build([...beforeProvider, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'provider_unconfirmed',
    });
    expect(writtenText(run.calls)).not.toContain('socket hang up');
  });

  it.each([
    ['a number that is not there', null],
    ['another phone number', { phoneNumberId: '333333333333333' }],
    ['another business account', { wabaId: '444444444444444' }],
  ])('fails closed on %s, before creating anything', async (_name, number) => {
    const gateway = createGateway({
      discoverNumber: jest.fn(async () =>
        number === null
          ? null
          : {
              wabaId: WABA,
              phoneNumberId: PHONE,
              verifiedName: null,
              displayPhoneNumber: null,
              isCoexistence: false,
              ...number,
            }
      ),
    });
    const run = build([...beforeProvider, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'provider_rejected',
    });
    expect(inserted(run.calls)).toHaveLength(0);
    expect(run.credentials.write).not.toHaveBeenCalled();
  });

  it('does not log the provider token or the signup code into any recorded write', async () => {
    const gateway = createGateway({
      exchangeCode: jest.fn(async () => {
        throw new GatewayError('rejected');
      }),
    });
    const run = build([...beforeProvider, OWNED], gateway);
    await run.complete({ code: 'secret-signup-code' });
    expect(writtenText(run.calls)).not.toContain('secret-signup-code');
  });
});

describe('completeWhatsAppConnect: preparing the channel', () => {
  const beforePrepare = [[attemptRow], OWNER];

  it('gives the attempt up as forbidden when the actor was revoked while the provider was being asked, without subscribing', async () => {
    const run = build([...beforePrepare, NOTHING, OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'forbidden',
    });
    expect(run.gateway.subscribeApp).not.toHaveBeenCalled();
    expect(run.credentials.write).not.toHaveBeenCalled();
  });

  it('throws an invalid-ticket error when the give-up itself finds the attempt already resolved', async () => {
    const run = build([...beforePrepare, NOTHING, NOTHING]);
    await expect(run.complete()).rejects.toBeInstanceOf(ConnectAttemptInvalidError);
  });

  it('throws an invalid-ticket error when the give-up fails to run', async () => {
    const run = build([...beforePrepare, NOTHING, new Error('connection lost')]);
    await expect(run.complete()).rejects.toBeInstanceOf(ConnectAttemptInvalidError);
  });

  it('fails as provider_rejected without creating a channel when the number already belongs to another channel', async () => {
    const run = build([...beforePrepare, OWNER, NOTHING, OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'provider_rejected',
    });
    expect(run.credentials.write).not.toHaveBeenCalled();
    expect(run.gateway.subscribeApp).not.toHaveBeenCalled();
  });

  it('creates nothing, and gives up as superseded, when the attempt no longer owns the provider call', async () => {
    const run = build([...beforePrepare, OWNER, [{ id: CHANNEL, version: 1 }], NOTHING, OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'superseded',
    });
    expect(run.credentials.write).not.toHaveBeenCalled();
    expect(run.gateway.subscribeApp).not.toHaveBeenCalled();
  });

  it.each([
    ['the channel disappeared', [NOTHING, OWNED]],
    [
      'the channel generation changed',
      [[{ id: CHANNEL, version: 9, providerIdentityRef: PHONE }], OWNED],
    ],
    [
      'the attempt no longer owns the call',
      [[{ id: CHANNEL, version: 2, providerIdentityRef: PHONE }], NOTHING, OWNED],
    ],
  ])('gives a reconnect up as superseded when %s before it was prepared', async (_name, tail) => {
    const reconnect = { ...attemptRow, reconnectChannelId: CHANNEL };
    const run = build([[reconnect], OWNER, [{ id: CHANNEL, version: 2 }], OWNER, ...tail]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'superseded',
    });
    expect(run.gateway.subscribeApp).not.toHaveBeenCalled();
    expect(run.credentials.write).not.toHaveBeenCalled();
  });

  it('fails a reconnect as wrong_account when the signed-up number is not the channel being reconnected', async () => {
    const reconnect = { ...attemptRow, reconnectChannelId: CHANNEL };
    const run = build([
      [reconnect],
      OWNER,
      [{ id: CHANNEL, version: 2 }],
      OWNER,
      [{ id: CHANNEL, version: 2, providerIdentityRef: '999999999999999' }],
      OWNED,
      OWNED,
    ]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'wrong_account',
    });
    expect(run.gateway.subscribeApp).not.toHaveBeenCalled();
    expect(run.credentials.write).not.toHaveBeenCalled();
  });
});

describe('completeWhatsAppConnect: a new channel', () => {
  // consume, pre-auth, prepare-auth, insert, record channel
  const prepared = [[attemptRow], OWNER, OWNER, [{ id: CHANNEL, version: 1 }], OWNED];
  // final transaction: lock channel, finish attempt, re-authorize, mark connected
  const finalSteps = [[{ id: CHANNEL, version: 1 }], OWNED, OWNER, undefined];

  it('connects only after the subscription read-back and health check, in order, and writes the token once with the channel', async () => {
    const order: string[] = [];
    const gateway = createGateway({
      exchangeCode: jest.fn(
        async () => (
          order.push('exchange'),
          { accessToken: 'synthetic-token', tokenExpiresAt: null }
        )
      ),
      discoverNumber: jest.fn(
        async () => (
          order.push('discover'),
          {
            wabaId: WABA,
            phoneNumberId: PHONE,
            verifiedName: 'Priya Sarees',
            displayPhoneNumber: '+91 99999 99999',
            isCoexistence: false,
          }
        )
      ),
      subscribeApp: jest.fn(async () => void order.push('subscribe')),
      readSubscriptions: jest.fn(async () => (order.push('readSubscriptions'), ['messages'])),
      readHealth: jest.fn(
        async () => (order.push('readHealth'), { status: 'CONNECTED', qualityRating: 'GREEN' })
      ),
    });
    const run = build([...prepared, ...finalSteps], gateway);
    await expect(run.complete()).resolves.toEqual({
      attemptId: ATTEMPT,
      status: 'completed',
      failureReason: null,
      returnUrl: `${WEB_BASE_URL}/connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`,
    });
    expect(order).toEqual(['exchange', 'discover', 'subscribe', 'readSubscriptions', 'readHealth']);
    const [channel] = inserted(run.calls);
    expect(channel).toMatchObject({
      workspaceId: WORKSPACE,
      type: 'whatsapp',
      providerIdentityRef: PHONE,
      wabaId: WABA,
      displayName: 'Priya Sarees',
      status: 'connecting',
    });
    expect(run.credentials.write).toHaveBeenCalledTimes(1);
    expect(run.credentials.write).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: WORKSPACE,
      channelId: CHANNEL,
      accessToken: 'synthetic-token',
      tokenExpiresAt: null,
    });
    const written = sets(run.calls);
    expect(written.at(-1)).toMatchObject({
      status: 'connected',
      statusReason: null,
      qualityRating: 'GREEN',
      wabaId: WABA,
    });
    expect(written.at(-2)).toMatchObject({ status: 'completed', resultChannelId: CHANNEL });
  });

  it.each([
    ['the verified name, trimmed', { verifiedName: '  Priya Sarees  ' }, 'Priya Sarees'],
    ['the phone number when there is no verified name', { verifiedName: null }, '+91 99999 99999'],
    [
      'a fallback when the provider gives neither',
      { verifiedName: null, displayPhoneNumber: null },
      'WhatsApp',
    ],
    [
      'a fallback when both are blank',
      { verifiedName: '   ', displayPhoneNumber: null },
      'WhatsApp',
    ],
    ['at most 120 characters', { verifiedName: 'x'.repeat(200) }, 'x'.repeat(120)],
  ])('names the channel with %s', async (_name, number, expected) => {
    const run = build([...prepared, ...finalSteps], createGateway({}, number));
    await run.complete();
    expect(inserted(run.calls)[0]).toMatchObject({ displayName: expected });
  });

  it('asks a Coexistence number for the echo subscription too, and keeps it unconnected without it', async () => {
    const gateway = createGateway({}, { isCoexistence: true });
    const run = build([...prepared, undefined, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'not_ready',
    });
    expect(gateway.subscribeApp).toHaveBeenCalledWith(
      expect.objectContaining({ isCoexistence: true })
    );
  });

  it.each([
    [
      'the subscription is missing',
      { readSubscriptions: jest.fn(async () => []) },
      'subscription_missing',
    ],
    [
      'the number is restricted',
      { readHealth: jest.fn(async () => ({ status: 'RESTRICTED', qualityRating: 'GREEN' })) },
      'status_risk',
    ],
    [
      'the quality is red',
      { readHealth: jest.fn(async () => ({ status: 'CONNECTED', qualityRating: 'RED' })) },
      'quality_risk',
    ],
  ])(
    'keeps the outcome unknown, never failed, and holds the channel in error when %s',
    async (_name, overrides, reason) => {
      const run = build([...prepared, undefined, OWNED], createGateway(overrides));
      await expect(run.complete()).resolves.toMatchObject({
        status: 'unknown',
        failureReason: 'not_ready',
      });
      const written = sets(run.calls);
      expect(written.at(-2)).toMatchObject({ status: 'error', statusReason: reason });
      expect(written.at(-1)).toMatchObject({
        status: 'unknown',
        failureReason: 'not_ready',
        resultChannelId: CHANNEL,
      });
      expect(run.credentials.write).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [
      'subscribing',
      {
        subscribeApp: jest.fn(async () => {
          throw new GatewayError('timeout');
        }),
      },
      'provider_timeout',
    ],
    [
      'reading the subscriptions',
      {
        readSubscriptions: jest.fn(async () => {
          throw new Error('boom');
        }),
      },
      'provider_unconfirmed',
    ],
    [
      'reading the health',
      {
        readHealth: jest.fn(async () => {
          throw new GatewayError('rejected');
        }),
      },
      'provider_unconfirmed',
    ],
  ])(
    'treats an exception while %s as unknown, because the app may already be subscribed',
    async (_name, overrides, reason) => {
      const run = build([...prepared, undefined, OWNED], createGateway(overrides));
      await expect(run.complete()).resolves.toMatchObject({
        status: 'unknown',
        failureReason: reason,
      });
      const written = sets(run.calls);
      expect(written.at(-2)).toMatchObject({
        status: 'connecting',
        statusReason: 'provider_timeout',
      });
      expect(written.at(-1)).toMatchObject({ resultChannelId: CHANNEL });
    }
  );

  it.each([
    [
      'the channel was disconnected or replaced (generation changed)',
      [[{ id: CHANNEL, version: 9 }]],
    ],
    ['the channel is gone', [NOTHING]],
    [
      'the attempt was resolved elsewhere (finish found nothing to end)',
      [[{ id: CHANNEL, version: 1 }], NOTHING],
    ],
    [
      'the actor was revoked after the subscription',
      [[{ id: CHANNEL, version: 1 }], OWNED, NOTHING],
    ],
  ])(
    'keeps the channel and ends unknown, claiming nothing absent, when %s',
    async (_name, final) => {
      const run = build([...prepared, ...final, OWNED]);
      await expect(run.complete()).resolves.toMatchObject({
        status: 'unknown',
        failureReason: 'provider_unconfirmed',
      });
      const written = sets(run.calls);
      expect(written.at(-1)).toMatchObject({ status: 'unknown', resultChannelId: CHANNEL });
      // No credential was released and nothing was disconnected.
      expect(written.some((value) => value.status === 'disconnected')).toBe(false);
      expect(argsOf(run.calls, 'delete')).toHaveLength(0);
    }
  );

  it('throws an invalid-ticket error when even the unknown outcome cannot be recorded because the attempt was resolved elsewhere', async () => {
    const run = build([...prepared, [{ id: CHANNEL, version: 9 }], NOTHING]);
    await expect(run.complete()).rejects.toBeInstanceOf(ConnectAttemptInvalidError);
  });

  it('records an unexpected database failure before the subscription as failed and rethrows it', async () => {
    const run = build([[attemptRow], OWNER, OWNER, new Error('db down'), OWNED]);
    await expect(run.complete()).rejects.toThrow('db down');
    expect(sets(run.calls).at(-1)).toMatchObject({
      status: 'failed',
      failureReason: 'provider_rejected',
      resultChannelId: null,
    });
  });

  it('records an unexpected failure after the subscription as unknown with the channel, and rethrows the original error', async () => {
    const run = build([
      ...prepared,
      [{ id: CHANNEL, version: 1 }],
      OWNED,
      OWNER,
      new Error('db down'),
      OWNED,
    ]);
    await expect(run.complete()).rejects.toThrow('db down');
    expect(sets(run.calls).at(-1)).toMatchObject({
      status: 'unknown',
      failureReason: 'provider_unconfirmed',
      resultChannelId: CHANNEL,
    });
  });

  it('still throws the original error when recording the outcome fails too', async () => {
    const run = build([
      [attemptRow],
      OWNER,
      OWNER,
      new Error('db down'),
      new Error('db still down'),
    ]);
    await expect(run.complete()).rejects.toThrow('db down');
  });
});

describe('completeWhatsAppConnect: reconnecting an existing channel', () => {
  const reconnect = { ...attemptRow, reconnectChannelId: CHANNEL };
  // consume, pre-auth, lock, prepare-auth, lock, still-owned
  const prepared = [
    [reconnect],
    OWNER,
    [{ id: CHANNEL, version: 2 }],
    OWNER,
    [{ id: CHANNEL, version: 2, providerIdentityRef: PHONE }],
    OWNED,
  ];

  it('rewrites the credentials only inside the final transaction, and never inserts a second channel', async () => {
    const run = build([...prepared, [{ id: CHANNEL, version: 2 }], OWNED, OWNER, undefined]);
    await expect(run.complete()).resolves.toMatchObject({ status: 'completed' });
    expect(inserted(run.calls)).toHaveLength(0);
    expect(run.credentials.write).toHaveBeenCalledTimes(1);
    expect(run.credentials.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channelId: CHANNEL, accessToken: 'synthetic-token' })
    );
    expect(sets(run.calls).at(-1)).toMatchObject({ status: 'connected' });
  });

  it('does not touch an existing channel when readiness fails, and records unknown without a result channel', async () => {
    const gateway = createGateway({ readSubscriptions: jest.fn(async () => []) });
    const run = build([...prepared, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'not_ready',
    });
    const written = sets(run.calls);
    expect(written.at(-1)).toMatchObject({ status: 'unknown', resultChannelId: null });
    expect(written.some((value) => value.status === 'error' || value.status === 'connecting')).toBe(
      false
    );
    expect(run.credentials.write).not.toHaveBeenCalled();
  });

  it('keeps the existing channel when a provider exception follows the subscription, as unknown', async () => {
    const gateway = createGateway({
      readHealth: jest.fn(async () => {
        throw new GatewayError('timeout');
      }),
    });
    const run = build([...prepared, OWNED], gateway);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'provider_timeout',
    });
    expect(sets(run.calls).at(-1)).toMatchObject({ resultChannelId: null });
  });

  it('ends unknown without releasing the channel when it was disconnected between the subscription and the commit', async () => {
    const run = build([...prepared, [{ id: CHANNEL, version: 3 }], OWNED]);
    await expect(run.complete()).resolves.toMatchObject({
      status: 'unknown',
      failureReason: 'provider_unconfirmed',
    });
    expect(run.credentials.write).not.toHaveBeenCalled();
    expect(sets(run.calls).at(-1)).toMatchObject({ status: 'unknown', resultChannelId: null });
  });

  it('records an unexpected failure after the subscription as unknown without claiming a result channel', async () => {
    const run = build([
      ...prepared,
      [{ id: CHANNEL, version: 2 }],
      OWNED,
      OWNER,
      new Error('db down'),
      OWNED,
    ]);
    await expect(run.complete()).rejects.toThrow('db down');
    expect(sets(run.calls).at(-1)).toMatchObject({ status: 'unknown', resultChannelId: null });
  });
});
