import { READINESS_CHECK_KEYS } from '@repo/contracts';

import {
  ApiError,
  createApiClient,
  getReceiptHealth,
  createActorBoundReceiptHealthClient,
  readActorBoundReceiptHealth,
  ReceiptHealthAttemptRetiredError,
  type ReceiptHealthReadAttempt,
} from '../src';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const NOW = '2026-12-30T10:00:00.000Z';
const codes = { invalid_receipt: 0, lease_expired: 0, status_held: 0, identity_held: 0, other: 0 };
const health = {
  workspaceId: WORKSPACE_ID,
  generatedAt: NOW,
  overall: 'local_checks_passed',
  providerVerification: 'unverified',
  receipts: {
    byStatus: { pending: 0, processing: 0, done: 1, failed: 0, dead: 0 },
    byEventType: { inbound_message: 1, echo_message: 0, message_status: 0 },
    bySource: { whatsapp: 1, instagram: 0 },
    failedByError: codes,
    deadByError: codes,
    oldestUnfinishedAgeSeconds: null,
    lastProcessedAt: NOW,
  },
  recentDead: [],
  channels: {
    total: 1,
    byStatus: {
      connecting: 0,
      connected: 1,
      reauthorization_required: 0,
      disconnected: 0,
      error: 0,
    },
  },
  checks: READINESS_CHECK_KEYS.map((key) => ({
    key,
    state:
      key === 'providerPermissions' || key === 'appReview'
        ? ('not_checked' as const)
        : ('ok' as const),
  })),
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getReceiptHealth', () => {
  it('reads only this workspace with no-store and the abort signal, and validates the body', async () => {
    const { client, fetchMock } = createClient(Response.json(health));
    const controller = new AbortController();
    await expect(
      getReceiptHealth(client, { workspaceId: WORKSPACE_ID }, { signal: controller.signal })
    ).resolves.toEqual(health);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/inbox/setup`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeDefined();
  });

  it('works without options', async () => {
    const { client } = createClient(Response.json(health));
    await expect(getReceiptHealth(client, { workspaceId: WORKSPACE_ID })).resolves.toEqual(health);
  });

  it('rejects a body that names another workspace, so it can never be shown as this one', async () => {
    const other = createClient(
      Response.json({ ...health, workspaceId: '9a1d2c3e-5b64-4f70-8e8b-2d3c4e5f6a71' })
    );
    await expect(
      getReceiptHealth(other.client, { workspaceId: WORKSPACE_ID })
    ).rejects.toMatchObject({ status: 502, code: 'response_workspace_mismatch' });
    // An upper-case echo is not an exact match either.
    const cased = createClient(
      Response.json({ ...health, workspaceId: WORKSPACE_ID.toUpperCase() })
    );
    await expect(getReceiptHealth(cased.client, { workspaceId: WORKSPACE_ID })).rejects.toThrow();
  });

  it('rejects refusals with the server status and never accepts fields outside the contract', async () => {
    const refused = createClient(
      Response.json({ error: { code: 'forbidden', message: 'Forbidden.' } }, { status: 403 })
    );
    await expect(
      getReceiptHealth(refused.client, { workspaceId: WORKSPACE_ID })
    ).rejects.toBeInstanceOf(ApiError);
    const leaky = createClient(Response.json({ ...health, providerEventRef: 'wamid.canary' }));
    await expect(getReceiptHealth(leaky.client, { workspaceId: WORKSPACE_ID })).rejects.toThrow();
  });
});

// The separate client is staged and never used by the existing GET or a real host.

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
function actorFixture(
  fetchMock: typeof fetch,
  auth?: Parameters<typeof createActorBoundReceiptHealthClient>[1]
) {
  const client = createActorBoundReceiptHealthClient('http://api.test', {
    ...auth,
    fetch: fetchMock,
  });
  const attempt: ReceiptHealthReadAttempt = Object.freeze({
    client,
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    userId: 'user-local',
    sessionId: 'session-local',
  });
  let current: typeof attempt | null = attempt;
  return {
    client,
    attempt,
    retire: () => {
      current = null;
    },
    isCurrent: (candidate: typeof attempt) => candidate === current,
  };
}

describe('actor-bound receipt health staged client', () => {
  it('sends only expected member in the private no-store POST, and accepts actual member/workspace attestation', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
      Response.json({ memberId: MEMBER_ID, health })
    );
    const { client, attempt, isCurrent } = actorFixture(fetchMock);
    const controller = new AbortController();
    await expect(
      readActorBoundReceiptHealth(client, attempt, isCurrent, { signal: controller.signal })
    ).resolves.toEqual({ memberId: MEMBER_ID, health });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/setup/actor-bound`
    );
    expect(new URL(String(url)).search).toBe('');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(init?.signal).toBeDefined();
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER_ID });
  });
  it('refuses malformed or mismatched actual attestation and never fabricates local session identity', async () => {
    for (const body of [
      { memberId: MEMBER_ID, health, sessionId: 'session-local' },
      { memberId: '22222222-2222-4222-8222-222222222222', health },
      {
        memberId: MEMBER_ID,
        health: { ...health, workspaceId: '22222222-2222-4222-8222-222222222222' },
      },
    ]) {
      const { client, attempt, isCurrent } = actorFixture(async () => Response.json(body));
      await expect(readActorBoundReceiptHealth(client, attempt, isCurrent)).rejects.toThrow();
    }
  });
  it('dispatches nothing for retired, aborted or wrong-client attempt', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
      Response.json({ memberId: MEMBER_ID, health })
    );
    const { client, attempt, retire, isCurrent } = actorFixture(fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(
      readActorBoundReceiptHealth(client, attempt, isCurrent, { signal: controller.signal })
    ).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
    const other = actorFixture(fetchMock);
    await expect(
      readActorBoundReceiptHealth(other.client, attempt, isCurrent)
    ).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
    retire();
    await expect(readActorBoundReceiptHealth(client, attempt, isCurrent)).rejects.toBeInstanceOf(
      ReceiptHealthAttemptRetiredError
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('refuses an old attempt retired while native cookie acquisition waits, before actual fetch', async () => {
    let resolveCookie!: (value: string) => void;
    const cookie = new Promise<string>((resolve) => {
      resolveCookie = resolve;
    });
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
      Response.json({ memberId: MEMBER_ID, health })
    );
    const { client, attempt, retire, isCurrent } = actorFixture(fetchMock, {
      auth: { usesBrowserCookies: false, getCookie: () => cookie },
    });
    const pending = readActorBoundReceiptHealth(client, attempt, isCurrent);
    retire();
    resolveCookie('test=synthetic');
    await expect(pending).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('never decodes a retired body without abort and preserves only concrete refusal status', async () => {
    for (const status of [200, 400, 401, 403, 404, 500]) {
      const response = Response.json(
        {
          error: { code: 'canary_code', message: 'private-canary', fields: { private: 'canary' } },
          memberId: MEMBER_ID,
          health,
        },
        { status }
      );
      const decode = jest.spyOn(response, 'json');
      let resolve!: (value: Response) => void;
      const pendingResponse = new Promise<Response>((done) => {
        resolve = done;
      });
      const { client, attempt, retire, isCurrent } = actorFixture(() => pendingResponse);
      const pending = readActorBoundReceiptHealth(client, attempt, isCurrent);
      retire();
      resolve(response);
      if ([401, 403, 404].includes(status)) {
        await expect(pending).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed',
          fields: undefined,
        });
      } else {
        await expect(pending).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
      }
      expect(decode).not.toHaveBeenCalled();
    }
  });
  it('does not recheck the root for a late 401 after only the caller opening retires', async () => {
    let finish!: (response: Response) => void;
    let dispatched!: () => void;
    const sent = new Promise<void>((resolve) => {
      dispatched = resolve;
    });
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const response = Response.json(
      { error: { code: 'private-canary', message: 'private-canary' } },
      { status: 401 }
    );
    const decode = jest.spyOn(response, 'json');
    const recheck = jest.fn();
    const captureRoot = jest.fn(() => () => true);
    const fallback = jest.fn();
    const { client, attempt, retire, isCurrent } = actorFixture(
      () => {
        dispatched();
        return delayed;
      },
      {
        auth: {
          usesBrowserCookies: true,
          captureRequestCurrent: captureRoot,
          captureUnauthorized: () => recheck,
          onUnauthorized: fallback,
        },
      }
    );
    const pending = readActorBoundReceiptHealth(client, attempt, isCurrent);
    await sent;
    retire();
    finish(response);
    await expect(pending).rejects.toMatchObject({
      status: 401,
      code: 'unknown_error',
      message: 'Request failed',
    });
    expect(captureRoot).toHaveBeenCalledTimes(1);
    expect(recheck).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it('runs only the captured recheck while both root and caller remain current', async () => {
    const captured = jest.fn();
    const fallback = jest.fn();
    const { client, attempt, isCurrent } = actorFixture(
      async () =>
        Response.json({ error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 }),
      {
        auth: {
          usesBrowserCookies: true,
          captureRequestCurrent: () => () => true,
          captureUnauthorized: () => captured,
          onUnauthorized: fallback,
        },
      }
    );
    await expect(readActorBoundReceiptHealth(client, attempt, isCurrent)).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
    });
    expect(captured).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('withholds success after captured root retires during body decoding even if caller stays current', async () => {
    let root = true;
    let start!: () => void;
    let finish!: (body: unknown) => void;
    const decoding = new Promise<void>((resolve) => {
      start = resolve;
    });
    const body = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const response = Response.json({});
    jest.spyOn(response, 'json').mockImplementation(() => {
      start();
      return body;
    });
    const { client, attempt, isCurrent } = actorFixture(async () => response, {
      auth: { usesBrowserCookies: true, captureRequestCurrent: () => () => root },
    });
    const pending = readActorBoundReceiptHealth(client, attempt, isCurrent);
    await decoding;
    root = false;
    finish({ memberId: MEMBER_ID, health });
    await expect(pending).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
  });

  it('checks active success status before decoding and rejects any other success', async () => {
    const response = Response.json({ memberId: MEMBER_ID, health }, { status: 201 });
    const decode = jest.spyOn(response, 'json');
    const { client, attempt, isCurrent } = actorFixture(async () => response);
    await expect(readActorBoundReceiptHealth(client, attempt, isCurrent)).rejects.toMatchObject({
      status: 502,
    });
    expect(decode).not.toHaveBeenCalled();
  });
  it('suppresses a body or error decoded while live if the proof retires before it resolves', async () => {
    for (const status of [200, 403]) {
      const response = Response.json({}, { status });
      let resolve!: (value: unknown) => void;
      let notifyRead!: () => void;
      const reading = new Promise<void>((done) => {
        notifyRead = done;
      });
      const body = new Promise<unknown>((done) => {
        resolve = done;
      });
      jest.spyOn(response, 'json').mockImplementation(() => {
        notifyRead();
        return body;
      });
      const { client, attempt, retire, isCurrent } = actorFixture(async () => response);
      const pending = readActorBoundReceiptHealth(client, attempt, isCurrent);
      await reading;
      retire();
      resolve({
        error: { code: 'canary', message: 'private-canary' },
        memberId: MEMBER_ID,
        health,
      });
      if (status === 403)
        await expect(pending).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed',
        });
      else await expect(pending).rejects.toBeInstanceOf(ReceiptHealthAttemptRetiredError);
    }
  });
});
