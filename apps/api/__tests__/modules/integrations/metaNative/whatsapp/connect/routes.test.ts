import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { WorkspaceRole } from '@repo/contracts';

import * as connectEntry from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect';
import {
  createSyntheticWhatsAppGateway,
  createWhatsAppConnectRoutes,
  type WhatsAppConnectDependencies,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect';
import { createFakeDatabase } from '../../../../../utils/fakeDatabase';

const WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const MEMBER = '11111111-2222-4333-8444-555555555555';
const USER = '99999999-8888-4777-8666-555555555555';
const ATTEMPT = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CHANNEL = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const WABA = '111111111111111';
const PHONE = '222222222222222';
const TICKET = 'T'.repeat(43);
const EXPIRES = new Date('2026-12-31T10:00:00.000Z');
const PRIVATE_NO_STORE = 'private, no-store';
const BASE = `/api/workspaces/${WORKSPACE}/inbox/channels/whatsapp`;

const OWNER = [{ role: WorkspaceRole.OWNER }];
const OWNED = [{ id: ATTEMPT }];
const attemptRow = {
  id: ATTEMPT,
  workspaceId: WORKSPACE,
  memberId: MEMBER,
  actorUserId: USER,
  reconnectChannelId: null,
  returnTarget: 'web',
  expiresAt: EXPIRES,
};

type Session = { id: string } | null;

/** Mounts the real routes over a queued fake database, a stub session and a stub membership; no provider is reachable. */
function build(
  queue: unknown[],
  {
    session = { id: USER } as Session,
    role = WorkspaceRole.OWNER as WorkspaceRole | null,
  }: { session?: Session; role?: WorkspaceRole | null } = {}
) {
  const { db, calls } = createFakeDatabase(queue);
  const { gateway, calls: providerCalls } = createSyntheticWhatsAppGateway();
  const credentials = { write: jest.fn(async () => undefined) };
  const getSessionUser = jest.fn(async () =>
    session ? { id: session.id, name: 'Seller', role: 'user' as const } : null
  );
  const findMembership = jest.fn(async () => (role ? { memberId: MEMBER, role } : null));
  const routes = createWhatsAppConnectRoutes({
    db,
    gateway,
    credentials,
    webBaseUrl: 'https://app.sellerdesk.example',
    appScheme: 'sellerdesk',
    getSessionUser,
    findMembership,
  } as unknown as Parameters<typeof createWhatsAppConnectRoutes>[0]);
  const send = (
    requestPath: string,
    method: string,
    body?: unknown,
    contentType = 'application/json'
  ) =>
    routes.request(requestPath, {
      method,
      headers: body === undefined ? {} : { 'content-type': contentType },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { send, calls, providerCalls, credentials, getSessionUser, findMembership };
}

/** Asserts the response is private and uncacheable and returns its JSON error code. */
async function errorCode(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
  return ((await response.json()) as { error: { code: string } }).error.code;
}

const completeBody = { ticket: TICKET, code: 'synthetic-ok', wabaId: WABA, phoneNumberId: PHONE };

describe('POST connect: authentication, membership and permission refusals', () => {
  it('answers 401 without a session, privately, before any database or membership lookup', async () => {
    const run = build([], { session: null });
    const response = await run.send(`${BASE}/connect`, 'POST', { returnTarget: 'web' });
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe('unauthorized');
    expect(run.findMembership).not.toHaveBeenCalled();
    expect(run.calls).toHaveLength(0);
  });

  it.each([
    [
      'a workspace the user is not an active member of',
      `/api/workspaces/${WORKSPACE}/inbox/channels/whatsapp/connect`,
      null,
    ],
    [
      'a malformed workspace id',
      '/api/workspaces/not-a-uuid/inbox/channels/whatsapp/connect',
      WorkspaceRole.OWNER,
    ],
  ])('answers 404 for %s, without revealing that it exists', async (_name, requestPath, role) => {
    const run = build([], { role });
    const response = await run.send(requestPath, 'POST', { returnTarget: 'web' });
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('workspace_not_found');
    expect(run.calls).toHaveLength(0);
  });

  it.each([WorkspaceRole.AGENT, WorkspaceRole.MODERATOR])(
    'answers 403 for %s, which lacks channels.manage, before touching the database',
    async (role) => {
      const run = build([], { role });
      const response = await run.send(`${BASE}/connect`, 'POST', { returnTarget: 'web' });
      expect(response.status).toBe(403);
      expect(await errorCode(response)).toBe('forbidden');
      expect(run.calls).toHaveLength(0);
    }
  );

  it('rejects a body that is not JSON, and one outside the schema, before the service runs', async () => {
    const wrongType = build([]);
    const notJson = await wrongType.send(
      `${BASE}/connect`,
      'POST',
      'returnTarget=web',
      'text/plain'
    );
    expect(notJson.status).toBeGreaterThanOrEqual(400);
    expect(notJson.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
    expect(wrongType.calls).toHaveLength(0);

    const invalid = build([]);
    const response = await invalid.send(`${BASE}/connect`, 'POST', { returnTarget: 'ftp' });
    expect(response.status).toBe(422);
    expect(await errorCode(response)).toBe('validation_failed');
    expect(invalid.calls).toHaveLength(0);
  });
});

describe('POST connect: outcomes', () => {
  it('answers 201 with the attempt, a setup link that holds the ticket only in its fragment, and no cache', async () => {
    const run = build([undefined, OWNER, undefined, [], [attemptRow]]);
    const response = await run.send(`${BASE}/connect`, 'POST', { returnTarget: 'web' });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
    const body = (await response.json()) as {
      attemptId: string;
      setupUrl: string;
      expiresAt: string;
    };
    expect(body.attemptId).toBe(ATTEMPT);
    const url = new URL(body.setupUrl);
    expect(url.search).toBe('');
    expect(url.hash).toContain('ticket=');
    expect(run.providerCalls).toHaveLength(0);
  });

  it('answers 403 when the service finds the actor no longer authorized, even though the session passed', async () => {
    const run = build([undefined, []]);
    const response = await run.send(`${BASE}/connect`, 'POST', { returnTarget: 'web' });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('forbidden');
  });

  it('answers 404 for a reconnect to a channel that is not a WhatsApp channel of the workspace', async () => {
    const run = build([undefined, OWNER, []]);
    const response = await run.send(`${BASE}/connect`, 'POST', {
      returnTarget: 'web',
      reconnectChannelId: CHANNEL,
    });
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('channel_not_found');
  });

  it('answers 409 unknown_outcome while an earlier attempt has no confirmed outcome', async () => {
    const run = build([undefined, OWNER, undefined, [{ id: 'earlier' }]]);
    const response = await run.send(`${BASE}/connect`, 'POST', { returnTarget: 'web' });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('unknown_outcome');
  });
});

describe('POST complete: the ticket is the only credential', () => {
  it('needs no session and never asks for one', async () => {
    const run = build([[]], { session: null, role: null });
    const response = await run.send(`${BASE}/complete`, 'POST', completeBody);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('connect_attempt_invalid');
    expect(run.getSessionUser).not.toHaveBeenCalled();
    expect(run.findMembership).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing ticket', { code: 'c', wabaId: WABA, phoneNumberId: PHONE }],
    ['a ticket that is not a string', { ...completeBody, ticket: 42 }],
    ['a ticket of the wrong shape', { ...completeBody, ticket: 'short' }],
    ['a null body', null],
  ])(
    'answers the same 409 for %s, with no hint of which check failed and no database access',
    async (_name, body) => {
      const run = build([]);
      const response = await run.send(`${BASE}/complete`, 'POST', body);
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('connect_attempt_invalid');
      expect(run.calls).toHaveLength(0);
    }
  );

  it('answers the same 409 for a malformed workspace id', async () => {
    const run = build([]);
    const response = await run.send(
      '/api/workspaces/not-a-uuid/inbox/channels/whatsapp/complete',
      'POST',
      completeBody
    );
    expect(response.status).toBe(409);
    expect(run.calls).toHaveLength(0);
  });

  it('answers 422 for a well-formed ticket with an invalid remainder, and rejects a non-JSON body', async () => {
    const invalid = build([]);
    const response = await invalid.send(`${BASE}/complete`, 'POST', { ticket: TICKET, code: '' });
    expect(response.status).toBe(422);
    expect(await errorCode(response)).toBe('validation_failed');
    expect(invalid.calls).toHaveLength(0);

    const wrongType = build([]);
    const notJson = await wrongType.send(`${BASE}/complete`, 'POST', 'ticket=1', 'text/plain');
    expect(notJson.status).toBeGreaterThanOrEqual(400);
    expect(notJson.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
  });

  it('connects through the synthetic gateway only and answers 200 with a return link bound to the attempt', async () => {
    const run = build([
      [attemptRow],
      OWNER,
      OWNER,
      [{ id: CHANNEL, version: 1 }],
      OWNED,
      [{ id: CHANNEL, version: 1 }],
      OWNED,
      OWNER,
      undefined,
    ]);
    const response = await run.send(`${BASE}/complete`, 'POST', completeBody);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
    expect(await response.json()).toEqual({
      attemptId: ATTEMPT,
      status: 'completed',
      failureReason: null,
      returnUrl: `https://app.sellerdesk.example/connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`,
    });
    // The only provider is the in-memory synthetic one, and it saw the whole flow.
    expect(run.providerCalls.map((call) => call.step)).toEqual([
      'exchangeCode',
      'discoverNumber',
      'subscribeApp',
      'readSubscriptions',
      'readHealth',
    ]);
    expect(run.credentials.write).toHaveBeenCalledTimes(1);
  });

  it('turns a late or replayed ticket into the same 409, with no provider call', async () => {
    const run = build([[]]);
    const response = await run.send(`${BASE}/complete`, 'POST', completeBody);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('connect_attempt_invalid');
    expect(run.providerCalls).toHaveLength(0);
  });

  it('does not map an unexpected database failure to a client error: it propagates to the application error handler', async () => {
    const run = build([new Error('db down')]);
    await expect(run.send(`${BASE}/complete`, 'POST', completeBody)).rejects.toThrow('db down');
  });
});

describe('GET connect/:attemptId', () => {
  const status = {
    attemptId: ATTEMPT,
    channelType: 'whatsapp',
    status: 'unknown',
    failureReason: 'provider_unconfirmed',
    resultChannelId: CHANNEL,
    expiresAt: EXPIRES,
  };

  it('answers 401 without a session, 404 for a non-member and 403 without channels.manage', async () => {
    const anonymous = build([], { session: null });
    const first = await anonymous.send(`${BASE}/connect/${ATTEMPT}`, 'GET');
    expect(first.status).toBe(401);
    expect(await errorCode(first)).toBe('unauthorized');

    const outsider = build([], { role: null });
    const second = await outsider.send(`${BASE}/connect/${ATTEMPT}`, 'GET');
    expect(second.status).toBe(404);
    expect(await errorCode(second)).toBe('workspace_not_found');

    const agent = build([], { role: WorkspaceRole.AGENT });
    const third = await agent.send(`${BASE}/connect/${ATTEMPT}`, 'GET');
    expect(third.status).toBe(403);
    expect(await errorCode(third)).toBe('forbidden');
    expect([anonymous, outsider, agent].every((run) => run.calls.length === 0)).toBe(true);
  });

  it('answers 404 for an attempt id that is not a UUID, without a database read', async () => {
    const run = build([]);
    const response = await run.send(`${BASE}/connect/not-a-uuid`, 'GET');
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('not_found');
    expect(run.calls).toHaveLength(0);
  });

  it('answers 404 when the locked snapshot does not prove the same actor, member and permission', async () => {
    const run = build([[]]);
    const response = await run.send(`${BASE}/connect/${ATTEMPT}`, 'GET');
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('not_found');
  });

  it('answers 200 with the status for the actor who started it, privately', async () => {
    const run = build([[{ ...status, role: WorkspaceRole.OWNER }]]);
    const response = await run.send(`${BASE}/connect/${ATTEMPT}`, 'GET');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
    expect(await response.json()).toEqual({ ...status, expiresAt: EXPIRES.toISOString() });
  });
});

describe('DELETE :channelId', () => {
  it('answers 401 without a session, 404 for a non-member and 403 without channels.manage', async () => {
    const anonymous = build([], { session: null });
    expect((await anonymous.send(`${BASE}/${CHANNEL}`, 'DELETE')).status).toBe(401);
    const outsider = build([], { role: null });
    expect((await outsider.send(`${BASE}/${CHANNEL}`, 'DELETE')).status).toBe(404);
    const agent = build([], { role: WorkspaceRole.AGENT });
    const response = await agent.send(`${BASE}/${CHANNEL}`, 'DELETE');
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('forbidden');
    expect([anonymous, outsider, agent].every((run) => run.calls.length === 0)).toBe(true);
  });

  it('answers 404 channel_not_found for an id that is not a UUID, and for a channel that is not a WhatsApp channel of the workspace', async () => {
    const malformed = build([]);
    const first = await malformed.send(`${BASE}/not-a-uuid`, 'DELETE');
    expect(first.status).toBe(404);
    expect(await errorCode(first)).toBe('channel_not_found');
    expect(malformed.calls).toHaveLength(0);

    const missing = build([[]]);
    const second = await missing.send(`${BASE}/${CHANNEL}`, 'DELETE');
    expect(second.status).toBe(404);
    expect(await errorCode(second)).toBe('channel_not_found');
  });

  it('answers 403 when the actor stopped being authorized, and leaves the channel untouched', async () => {
    const run = build([[{ id: CHANNEL, version: 1 }], []]);
    const response = await run.send(`${BASE}/${CHANNEL}`, 'DELETE');
    expect(response.status).toBe(403);
    expect(run.calls.map((call) => call.method)).not.toContain('delete');
  });

  it('answers 200 with the disconnected channel after the one transaction', async () => {
    const run = build([
      [{ id: CHANNEL, version: 1 }],
      OWNER,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const response = await run.send(`${BASE}/${CHANNEL}`, 'DELETE');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_NO_STORE);
    expect(await response.json()).toEqual({ channelId: CHANNEL, status: 'disconnected' });
  });
});

describe('default gates: nothing here is live, mounted or given a real provider', () => {
  it('exposes only the router factory, the synthetic gateway, the readiness rule and the failure type', () => {
    expect(Object.keys(connectEntry).sort()).toEqual([
      'GatewayError',
      'SYNTHETIC_CODE_PREFIX',
      'createSyntheticWhatsAppGateway',
      'createWhatsAppConnectRoutes',
      'evaluateReadiness',
    ]);
    expect(connectEntry.SYNTHETIC_CODE_PREFIX).toBe('synthetic-');
    expect(
      connectEntry.evaluateReadiness({
        isCoexistence: false,
        subscribedFields: [],
        health: { status: '', qualityRating: null },
      })
    ).toEqual({ ready: false, reason: 'subscription_missing' });
    expect(new connectEntry.GatewayError('timeout').kind).toBe('timeout');
  });

  const SRC = path.resolve(__dirname, '../../../../../../src');
  const CONNECT_DIR = path.join(SRC, 'modules/integrations/metaNative/whatsapp/connect');

  /** Every TypeScript source file under a directory. */
  function sourceFiles(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) return sourceFiles(full);
      return full.endsWith('.ts') ? [full] : [];
    });
  }

  it('is imported by no other source file, so no application entry mounts the routes or builds a connect gateway', () => {
    const importers = sourceFiles(SRC)
      .filter((file) => !file.startsWith(CONNECT_DIR))
      .filter((file) =>
        /whatsapp\/connect|createWhatsAppConnectRoutes|createSyntheticWhatsAppGateway/.test(
          readFileSync(file, 'utf8')
        )
      );
    expect(importers).toEqual([]);
  });

  it('reads no provider credential, token or network client in any connect source file', () => {
    for (const file of sourceFiles(CONNECT_DIR)) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(
        /process\.env|\bfetch\(|graph\.facebook|XMLHttpRequest|from 'node:(http|https|net)'/
      );
    }
  });

  it('has no real gateway: the only WhatsAppConnectGateway implementation is the in-memory synthetic one, which must be injected', () => {
    const implementers = sourceFiles(CONNECT_DIR).filter((file) =>
      /implements\s+WhatsAppConnectGateway|async\s+exchangeCode\s*\(/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(implementers.map((file) => path.basename(file))).toEqual(['syntheticGateway.ts']);
  });

  it('refuses to mount with an unsafe or non-origin web base URL', () => {
    const base = {
      db: createFakeDatabase([]).db,
      gateway: createSyntheticWhatsAppGateway().gateway,
      credentials: { write: async () => undefined },
      appScheme: 'sellerdesk',
      getSessionUser: async () => null,
      findMembership: async () => null,
    } as unknown as WhatsAppConnectDependencies & Parameters<typeof createWhatsAppConnectRoutes>[0];
    expect(() =>
      createWhatsAppConnectRoutes({ ...base, webBaseUrl: 'http://app.example.com' })
    ).toThrow();
    expect(() =>
      createWhatsAppConnectRoutes({ ...base, webBaseUrl: 'https://app.example.com/x?y=1' })
    ).toThrow();
  });
});
