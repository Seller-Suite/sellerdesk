import { Hono } from 'hono';

import { REQUEST_ID_HEADER } from '../../src/middleware/constants';
import { errorHandler } from '../../src/middleware/errorHandler';
import { requestIdMiddleware } from '../../src/middleware/requestId';
import type { RequestContext } from '../../src/middleware/types';

it('correlates a generic 500 with its route template and a safe database error code', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const app = new Hono<RequestContext>()
    .use('*', requestIdMiddleware)
    .onError(errorHandler)
    .get('/users/:id', () => {
      const cause = Object.assign(new Error('private database detail'), { code: '42703' });
      throw new Error('private query details', { cause });
    });

  try {
    const response = await app.request('/users/private-id?token=private-token', {
      headers: { [REQUEST_ID_HEADER]: 'caller-id' },
    });
    const requestId = response.headers.get(REQUEST_ID_HEADER);

    expect(response.status).toBe(500);
    expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(await response.json()).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong' },
    });
    expect(log).toHaveBeenCalledWith('Unhandled API error', {
      requestId,
      method: 'GET',
      route: '/users/:id',
      category: 'database_schema',
      code: '42703',
    });
  } finally {
    log.mockRestore();
  }
});
