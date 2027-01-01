import { createApiClient, getBusinessSettings, updateBusinessSettings } from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const VERSION = '2026-12-30T10:15:30.123Z';
const settings = {
  workspaceId: WORKSPACE_ID,
  name: 'TEST-ONLY Business',
  timezone: 'Asia/Kolkata',
  category: 'Fashion',
  country: 'IN',
  currency: 'INR',
  description: null,
  websiteUrl: null,
  taxId: null,
  companyEmail: null,
  version: VERSION,
  lockedFields: ['country', 'currency'],
  readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: false },
};
const URL_PATH = `http://api.test/api/workspaces/${WORKSPACE_ID}/business-settings`;

/** A real typed transport over a disposable mock response. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getBusinessSettings', () => {
  it('reads the settings with no-store and the abort signal', async () => {
    const { client, fetchMock } = setup(Response.json({ settings }));
    const signal = new AbortController().signal;
    await expect(getBusinessSettings(client, WORKSPACE_ID, { signal })).resolves.toEqual(settings);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(URL_PATH);
    expect(init).toMatchObject({ method: 'GET', signal, cache: 'no-store' });
  });

  it('requires the actor receipt only for strict reads without putting the member ID in a URL or header', async () => {
    const { client, fetchMock } = setup(Response.json({ settings, actorMemberId: MEMBER_ID }));
    await expect(
      getBusinessSettings(client, WORKSPACE_ID, { includeActor: true })
    ).resolves.toEqual({ settings, actorMemberId: MEMBER_ID });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(URL_PATH);
    expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
    await expect(
      getBusinessSettings(setup(Response.json({ settings })).client, WORKSPACE_ID, {
        includeActor: true,
      })
    ).rejects.toThrow('actor receipt');
  });

  it('does not dispatch a guarded read that retires while native credentials are held', async () => {
    let release!: (cookie: string) => void;
    const cookie = new Promise<string>((resolve) => {
      release = resolve;
    });
    const getCookie = jest.fn(() => cookie);
    const fetchMock = jest.fn(async () => Response.json({ settings, actorMemberId: MEMBER_ID }));
    const client = createApiClient('http://api.test', {
      fetch: fetchMock,
      auth: { usesBrowserCookies: false, getCookie },
    });
    let current = true;
    const read = getBusinessSettings(client, WORKSPACE_ID, {
      includeActor: true,
      isCurrent: () => current,
    });
    expect(getCookie).toHaveBeenCalledTimes(1);
    current = false;
    release('session=retired');
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not decode a late private success and preserves only a real late refusal status', async () => {
    for (const status of [200, 401, 403, 404]) {
      let release!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const fetchMock = jest.fn(() => response);
      const client = createApiClient('http://api.test', { fetch: fetchMock });
      let current = true;
      const read = getBusinessSettings(client, WORKSPACE_ID, {
        includeActor: true,
        isCurrent: () => current,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      current = false;
      const answer = Response.json({ settings, actorMemberId: MEMBER_ID }, { status });
      const decode = jest.spyOn(answer, 'json');
      release(answer);
      if (status === 200) await expect(read).rejects.toThrow('retired');
      else
        await expect(read).rejects.toMatchObject({
          name: 'ApiError',
          status,
          code: 'unknown_error',
          message: 'Request failed',
        });
      expect(decode).not.toHaveBeenCalled();
    }
  });

  it('throws a typed ApiError for a denied caller and returns no data', async () => {
    const { client } = setup(
      Response.json({ error: { code: 'forbidden', message: 'No access.' } }, { status: 403 })
    );
    await expect(getBusinessSettings(client, WORKSPACE_ID)).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'forbidden',
    });
  });

  it('rejects a response for a different workspace, on read and on update', async () => {
    const other = { ...settings, workspaceId: '11111111-1111-4111-8111-111111111111' };
    await expect(
      getBusinessSettings(setup(Response.json({ settings: other })).client, WORKSPACE_ID)
    ).rejects.toThrow('different workspace');
    await expect(
      updateBusinessSettings(setup(Response.json({ settings: other })).client, WORKSPACE_ID, {
        expectedVersion: VERSION,
        name: 'New',
      })
    ).rejects.toThrow('different workspace');
  });

  it('accepts the requested workspace id in any letter case', async () => {
    const { client } = setup(Response.json({ settings }));
    await expect(getBusinessSettings(client, WORKSPACE_ID.toUpperCase())).resolves.toEqual(
      settings
    );
  });

  it('rejects a response that is not the settings shape', async () => {
    const { client } = setup(Response.json({ settings: { ...settings, version: 'x' } }));
    await expect(getBusinessSettings(client, WORKSPACE_ID)).rejects.toThrow();
  });
});

describe('updateBusinessSettings', () => {
  it('sends only the validated change with the expected version', async () => {
    const { client, fetchMock } = setup(Response.json({ settings: { ...settings, name: 'New' } }));
    const saved = await updateBusinessSettings(client, WORKSPACE_ID, {
      expectedVersion: VERSION,
      name: ' New ',
      taxId: '',
    });
    expect(saved.name).toBe('New');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(URL_PATH);
    expect(init).toMatchObject({ method: 'PATCH', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedVersion: VERSION,
      name: 'New',
      taxId: null,
    });
  });

  it('sends an optional member assertion in the body and accepts only the same attested response', async () => {
    const request = { expectedVersion: VERSION, expectedMemberId: MEMBER_ID, name: 'New' };
    const { client, fetchMock } = setup(Response.json({ settings, actorMemberId: MEMBER_ID }));
    await expect(updateBusinessSettings(client, WORKSPACE_ID, request)).resolves.toEqual(settings);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(URL_PATH);
    expect(JSON.parse(String(init?.body))).toEqual(request);
    for (const body of [
      { settings },
      { settings, actorMemberId: '22222222-2222-4222-8222-222222222222' },
    ]) {
      await expect(
        updateBusinessSettings(setup(Response.json(body)).client, WORKSPACE_ID, request)
      ).rejects.toThrow('actor receipt');
    }
  });

  it('refuses a locked field or an empty change before any network call', async () => {
    const { client, fetchMock } = setup(Response.json({ settings }));
    await expect(
      updateBusinessSettings(client, WORKSPACE_ID, {
        expectedVersion: VERSION,
        currency: 'USD',
      } as never)
    ).rejects.toThrow();
    await expect(
      updateBusinessSettings(client, WORKSPACE_ID, { expectedVersion: VERSION })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a version conflict by its stable code', async () => {
    const { client } = setup(
      Response.json(
        { error: { code: 'settings_version_conflict', message: 'Changed elsewhere.' } },
        { status: 409 }
      )
    );
    await expect(
      updateBusinessSettings(client, WORKSPACE_ID, { expectedVersion: VERSION, name: 'New' })
    ).rejects.toMatchObject({ status: 409, code: 'settings_version_conflict' });
  });
});
