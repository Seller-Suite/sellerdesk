import { parseEnv } from '../../../src/env';
import { AUTH_CLIENT_IP_HEADER } from '../../../src/modules/auth/constants';
import {
  resolveSocialProviders,
  resolveWebOrigin,
  withAuthClientIp,
} from '../../../src/modules/auth/utils';

it('derives OAuth options and public names together without exposing credentials in the names', () => {
  const env = parseEnv({
    REDIS_URL: 'redis://localhost:6379',
    DATABASE_URL: 'postgres://localhost/example',
    BETTER_AUTH_URL: 'http://localhost:3001',
    BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
    GOOGLE_CLIENT_ID: 'test-google-id',
    GOOGLE_CLIENT_SECRET: 'test-google-secret',
  });

  expect(resolveSocialProviders(env)).toEqual({
    configuration: {
      google: {
        clientId: 'test-google-id',
        clientSecret: 'test-google-secret',
        requireEmailVerification: true,
      },
    },
    names: ['google'],
  });
});

it('uses the first web origin and rejects paths', () => {
  expect(resolveWebOrigin(['https://web.example', 'https://other.example'])).toBe(
    'https://web.example'
  );
  expect(() => resolveWebOrigin(['https://web.example/path'])).toThrow();
});

it('replaces the client-supplied address and preserves the body', async () => {
  const request = new Request('http://localhost/api/auth/sign-in/email', {
    method: 'POST',
    headers: { [AUTH_CLIENT_IP_HEADER]: '192.0.2.99' },
    body: '{}',
  });

  const forwarded = withAuthClientIp(request, '192.0.2.10');
  expect(forwarded.headers.get(AUTH_CLIENT_IP_HEADER)).toBe('192.0.2.10');
  expect(await forwarded.json()).toEqual({});
});

it('removes the client-supplied address when the runtime does not have one', () => {
  const request = new Request('http://localhost/api/auth/get-session', {
    headers: { [AUTH_CLIENT_IP_HEADER]: '192.0.2.99' },
  });

  expect(withAuthClientIp(request, undefined).headers.has(AUTH_CLIENT_IP_HEADER)).toBe(false);
});
