import { READINESS_CHECK_KEYS } from '@repo/contracts';

import { ApiError, createApiClient, getReceiptHealth } from '../src';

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
