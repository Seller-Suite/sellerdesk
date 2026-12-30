import { createApiClient, getBusinessSettings, updateBusinessSettings } from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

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
