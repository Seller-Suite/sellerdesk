import { createApiClient } from '../src/client';
import {
  LinkedCustomerRetired,
  readInboxLinkedCustomer,
  type LinkedCustomerAttempt,
} from '../src/inboxLinkedCustomer';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = {
  workspaceId: uuid(1),
  userId: uuid(2),
  memberId: uuid(3),
  sessionId: uuid(4),
  conversationId: uuid(5),
  customerId: uuid(6),
};
const page = {
  workspaceId: identity.workspaceId,
  userId: identity.userId,
  memberId: identity.memberId,
  sessionId: identity.sessionId,
  conversationId: identity.conversationId,
  customer: {
    customerId: identity.customerId,
    displayName: 'Synthetic customer',
    phoneLast4: '1234',
    channels: ['whatsapp'],
    customerSince: '2026-01-01T00:00:00.000Z',
    tags: [],
    orders: null,
  },
};
function attempt(
  fetcher: typeof fetch,
  getCookie: () => string | Promise<string> = () => 'fixture=only'
) {
  let current = true;
  const value: LinkedCustomerAttempt = {
    ...identity,
    client: createApiClient('https://example.test', {
      fetch: fetcher,
      auth: { usesBrowserCookies: false, getCookie },
    }),
    canReadOrders: false,
    isCurrent: () => current,
  };
  return {
    value,
    retire: () => {
      current = false;
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('actor-bound linked customer SDK', () => {
  it('uses exact body-only private route, no fallback and no query', async () => {
    const fetcher = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(page)
    );
    expect(await readInboxLinkedCustomer(attempt(fetcher).value)).toEqual(page);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [input, init] = fetcher.mock.calls[0]!;
    expect(String(input)).toBe(
      `https://example.test/api/workspaces/${identity.workspaceId}/inbox/conversations/${identity.conversationId}/linked-customer`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedUserId: identity.userId,
      expectedMemberId: identity.memberId,
      expectedSessionId: identity.sessionId,
      expectedCustomerId: identity.customerId,
    });
  });
  it.each(['workspaceId', 'userId', 'memberId', 'sessionId', 'conversationId'] as const)(
    'refuses response with other %s',
    async (field) => {
      await expect(
        readInboxLinkedCustomer(
          attempt(async () => Response.json({ ...page, [field]: uuid(8) })).value
        )
      ).rejects.toThrow('mismatch');
    }
  );
  it('refuses a different linked customer and unexpected orders', async () => {
    await expect(
      readInboxLinkedCustomer(
        attempt(async () =>
          Response.json({ ...page, customer: { ...page.customer, customerId: uuid(8) } })
        ).value
      )
    ).rejects.toThrow('mismatch');
    await expect(
      readInboxLinkedCustomer(
        attempt(async () =>
          Response.json({
            ...page,
            customer: {
              ...page.customer,
              orders: { totalOrders: 0, totalSpentMinor: 0, currency: 'INR', recent: [] },
            },
          })
        ).value
      )
    ).rejects.toThrow('mismatch');
  });
  it('does not dispatch a native cookie held across retirement', async () => {
    const cookie = deferred<string>();
    const fetcher = jest.fn(async () => Response.json(page));
    const a = attempt(fetcher, () => cookie.promise);
    const pending = readInboxLinkedCustomer(a.value);
    a.retire();
    cookie.resolve('fixture=only');
    await expect(pending).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not decode late successful private body or status-only refusal', async () => {
    for (const status of [200, 403]) {
      const response = deferred<Response>();
      const fetcher = jest.fn(() => response.promise);
      const a = attempt(fetcher);
      const pending = readInboxLinkedCustomer(a.value);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetcher).toHaveBeenCalledTimes(1);
      const raw = Response.json(page, { status });
      const decode = jest.spyOn(raw, 'json');
      a.retire();
      response.resolve(raw);
      if (status === 200) await expect(pending).rejects.toBeInstanceOf(LinkedCustomerRetired);
      else
        await expect(pending).rejects.toMatchObject({
          status: 403,
          code: 'unknown_error',
          message: 'Request failed',
        });
      expect(decode).not.toHaveBeenCalled();
    }
  });
  it('refuses aborted opening before credentials and dispatch', async () => {
    const fetcher = jest.fn(async () => Response.json(page));
    const cookie = jest.fn(() => 'fixture=only');
    const controller = new AbortController();
    controller.abort();
    await expect(
      readInboxLinkedCustomer(attempt(fetcher, cookie).value, controller.signal)
    ).rejects.toBeInstanceOf(LinkedCustomerRetired);
    expect(cookie).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves ordinary current link-not-found error and refuses non-200 success', async () => {
    const a = attempt(async () =>
      Response.json(
        { error: { code: 'not_found', message: 'Linked customer not found.' } },
        { status: 404 }
      )
    );
    await expect(readInboxLinkedCustomer(a.value)).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    const b = attempt(async () => Response.json(page, { status: 201 }));
    await expect(readInboxLinkedCustomer(b.value)).rejects.toThrow('mismatch');
  });
  it('never decodes stale error into private state even if retired during decode', async () => {
    const decoded = deferred<unknown>();
    const response = Response.json(
      { error: { code: 'forbidden', message: 'Private detail' } },
      { status: 403 }
    );
    const spy = jest.spyOn(response, 'json').mockImplementation(() => decoded.promise);
    const a = attempt(async () => response);
    const pending = readInboxLinkedCustomer(a.value);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spy).toHaveBeenCalledTimes(1);
    a.retire();
    decoded.resolve({ error: { code: 'forbidden', message: 'Private detail' } });
    await expect(pending).rejects.toMatchObject({
      status: 403,
      code: 'unknown_error',
      message: 'Request failed',
    });
  });
  it('rejects current malformed JSON and retired JSON rejection', async () => {
    const malformed = new Error('synthetic malformed');
    const first = Response.json(page);
    jest.spyOn(first, 'json').mockRejectedValue(malformed);
    await expect(readInboxLinkedCustomer(attempt(async () => first).value)).rejects.toBe(malformed);
    let reject!: (error: unknown) => void;
    const held = new Promise<unknown>((_resolve, no) => {
      reject = no;
    });
    const response = Response.json(page);
    const spy = jest.spyOn(response, 'json').mockImplementation(() => held);
    const a = attempt(async () => response);
    const pending = readInboxLinkedCustomer(a.value);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spy).toHaveBeenCalledTimes(1);
    a.retire();
    reject(malformed);
    await expect(pending).rejects.toBeInstanceOf(LinkedCustomerRetired);
  });
  it('accepts exact authorized order summary but refuses duplicate recent IDs', async () => {
    const recent = {
      orderId: uuid(7),
      orderNumber: 'SS-42',
      status: 'new',
      placedAt: '2026-01-01T00:00:00.000Z',
      totalMinor: 100,
      currency: 'INR',
    };
    const withOrder = {
      ...page,
      customer: {
        ...page.customer,
        orders: { totalOrders: 1, totalSpentMinor: 100, currency: 'INR', recent: [recent] },
      },
    };
    const a = attempt(async () => Response.json(withOrder));
    await expect(readInboxLinkedCustomer({ ...a.value, canReadOrders: true })).resolves.toEqual(
      withOrder
    );
    const b = attempt(async () =>
      Response.json({
        ...withOrder,
        customer: {
          ...withOrder.customer,
          orders: { ...withOrder.customer.orders, recent: [recent, recent] },
        },
      })
    );
    await expect(readInboxLinkedCustomer({ ...b.value, canReadOrders: true })).rejects.toThrow(
      'mismatch'
    );
  });
});
