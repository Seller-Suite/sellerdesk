import {
  ApiError,
  createCustomerSegmentClient,
  listCustomerSegmentTags,
  searchCustomerSegment,
} from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const MEMBER_ID = '44444444-4444-4444-8444-444444444444';
const TAG_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const tag = { tagId: TAG_ID, name: 'TEST-ONLY VIP' };
const member = { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Customer', phoneLast4: '0100' };

/** A real transport with disposable mock data. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return {
    client: createCustomerSegmentClient('http://api.test/', { fetch: fetchMock }),
    fetchMock,
  };
}

describe('listCustomerSegmentTags', () => {
  it('posts the cursor in a body with no URL data, abort and no-store', async () => {
    const page = { items: [{ ...tag, customerCount: 2 }], nextCursor: 'next_-1' };
    const { client, fetchMock } = setup(Response.json(page));
    const signal = new AbortController().signal;
    await expect(
      listCustomerSegmentTags(
        client,
        WORKSPACE_ID,
        { expectedMemberId: MEMBER_ID, cursor: 'abc_-123' },
        { signal }
      )
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${WORKSPACE_ID}/customer-segments/tags`
    );
    expect(init).toMatchObject({ method: 'POST', signal, cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedMemberId: MEMBER_ID,
      cursor: 'abc_-123',
    });
  });

  it('refuses a malformed request before any network call, and an off-contract response', async () => {
    const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: null, extra: 1 }));
    await expect(
      listCustomerSegmentTags(client, 'not-a-uuid', { expectedMemberId: MEMBER_ID })
    ).rejects.toThrow();
    await expect(
      listCustomerSegmentTags(client, WORKSPACE_ID, { expectedMemberId: MEMBER_ID, cursor: 'a b' })
    ).rejects.toThrow();
    await expect(listCustomerSegmentTags(client, WORKSPACE_ID, {} as never)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(
      listCustomerSegmentTags(client, WORKSPACE_ID, { expectedMemberId: MEMBER_ID })
    ).rejects.toThrow();
  });
});

describe('searchCustomerSegment', () => {
  it('posts one tag id, the trimmed search and the cursor only in the body', async () => {
    const page = { tag, matchingCount: 1, items: [member], nextCursor: null };
    const { client, fetchMock } = setup(Response.json(page));
    await expect(
      searchCustomerSegment(client, WORKSPACE_ID, {
        expectedMemberId: MEMBER_ID,
        tagId: TAG_ID,
        search: ' TEST ',
        cursor: 'abc',
      })
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${WORKSPACE_ID}/customer-segments/search`
    );
    expect(String(url)).not.toContain('?');
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedMemberId: MEMBER_ID,
      tagId: TAG_ID,
      search: 'TEST',
      cursor: 'abc',
    });
  });

  it('surfaces API refusals as ApiError and rejects a tag list or off-contract response', async () => {
    const refused = setup(
      Response.json({ error: { code: 'not_found', message: 'Tag not found.' } }, { status: 404 })
    );
    await expect(
      searchCustomerSegment(refused.client, WORKSPACE_ID, {
        expectedMemberId: MEMBER_ID,
        tagId: TAG_ID,
      })
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(
      searchCustomerSegment(refused.client, WORKSPACE_ID, {
        expectedMemberId: MEMBER_ID,
        tagId: TAG_ID,
      })
    ).rejects.toBeInstanceOf(ApiError);
    const offContract = setup(
      Response.json({ tag, matchingCount: 1, items: [member], nextCursor: null, outstanding: 0 })
    );
    await expect(
      searchCustomerSegment(offContract.client, WORKSPACE_ID, {
        expectedMemberId: MEMBER_ID,
        tagId: TAG_ID,
      })
    ).rejects.toThrow();
    await expect(
      searchCustomerSegment(offContract.client, WORKSPACE_ID, {
        expectedMemberId: MEMBER_ID,
        tagId: [TAG_ID],
      } as never)
    ).rejects.toThrow();
  });
});
