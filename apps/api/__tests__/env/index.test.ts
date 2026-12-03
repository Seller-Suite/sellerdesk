import { parseEnv } from '../../src/env';
import { parseCorsOrigins } from '../../src/env/utils';

const requiredEnv = {
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgres://localhost/example',
  BETTER_AUTH_URL: 'http://localhost:3001',
  BETTER_AUTH_SECRET: 'test-only-secret-with-at-least-32-characters',
};

describe('parseEnv', () => {
  it('applies defaults for optional values', () => {
    expect(parseEnv(requiredEnv)).toEqual({
      ...requiredEnv,
      APP_SCHEME: 'expo-turbo-starter',
      API_PORT: 3001,
      REDIS_RATE_LIMIT_PREFIX: 'sellerdesk:rate-limit',
      NOVU_VERIFICATION_WORKFLOW: 'account-activation',
      NOVU_PASSWORD_RESET_WORKFLOW: 'password-reset',
      CORS_ORIGIN: 'http://localhost:8081',
    });
  });

  it('treats blank optional credentials as unconfigured', () => {
    const env = parseEnv({ ...requiredEnv, NOVU_API_KEY: '', GOOGLE_CLIENT_ID: ' ' });
    expect(env.NOVU_API_KEY).toBeUndefined();
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
  });

  it('requires the ID and secret together for each social provider', () => {
    expect(() => parseEnv({ ...requiredEnv, GOOGLE_CLIENT_ID: 'test-id' })).toThrow(
      'Configure both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
    );
  });

  it('coerces the port from a string', () => {
    expect(parseEnv({ ...requiredEnv, API_PORT: '4000' }).API_PORT).toBe(4000);
  });

  it('normalizes the optional trusted proxy header', () => {
    expect(
      parseEnv({ ...requiredEnv, AUTH_TRUSTED_PROXY_IP_HEADER: ' X-Real-IP ' })
        .AUTH_TRUSTED_PROXY_IP_HEADER
    ).toBe('x-real-ip');
  });

  it.each([
    ['DATABASE_URL', undefined],
    ['REDIS_URL', undefined],
    ['REDIS_URL', 'https://redis.example.test'],
    ['AUTH_TRUSTED_PROXY_IP_HEADER', 'x-real-ip, x-forwarded-for'],
    ['BETTER_AUTH_SECRET', 'too-short'],
    ['BETTER_AUTH_URL', 'https://example.test/api/auth'],
  ])('rejects an invalid %s', (key, value) => {
    expect(() => parseEnv({ ...requiredEnv, [key]: value })).toThrow();
  });
});

describe('parseCorsOrigins', () => {
  it('splits, trims and drops empty entries', () => {
    expect(parseCorsOrigins(' http://a.test , ,http://b.test ')).toEqual([
      'http://a.test',
      'http://b.test',
    ]);
  });
});
