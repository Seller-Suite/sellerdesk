import { createDatabase } from '@repo/database';

import { createAuthService, createDrizzleAuthAdapter } from '../../../src/modules/auth/authService';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

it('accepts a session request with the production Drizzle schema and no session cookie', async () => {
  // Better Auth validates the Drizzle table definitions without connecting for a cookie-free request.
  const { db, close } = createDatabase('postgres://test:test@localhost:5432/test');
  const baseURL = 'http://localhost:3001';
  const auth = createAuthService(createDrizzleAuthAdapter(db), {
    baseURL,
    secret: 'test-secret-with-at-least-32-characters',
    trustedOrigins: [baseURL],
    rateLimiter: createMemoryRateLimiter(),
  });

  try {
    const response = await auth.handler(new Request(`${baseURL}/api/auth/get-session`));

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  } finally {
    await close();
  }
});
