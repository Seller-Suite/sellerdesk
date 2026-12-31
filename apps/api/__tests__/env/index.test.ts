import { parseEnv } from '../../src/env';
import {
  assertInboxEnv,
  isCatalogWritesEnabled,
  isStockAdjustEnabled,
  isInboxEnabled,
  isManualOrderCreateEnabled,
  isOrderCreateEnabled,
  isOutboundSenderEnabled,
  parseCorsOrigins,
} from '../../src/env/utils';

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
      MAIL_FROM_NAME: 'SellerDesk',
      CORS_ORIGIN: 'http://localhost:8081',
      INBOX_LOOPS_ENABLED: false,
      INBOX_OUTBOUND_SENDER_ENABLED: false,
      ORDERS_CREATE_ENABLED: false,
      ORDERS_MANUAL_CREATE_ENABLED: false,
      CATALOG_WRITES_ENABLED: false,
      STOCK_ADJUST_ENABLED: false,
      INBOX_WINDOW_SAFETY_MARGIN_SECONDS: 300,
      INBOX_WINDOW_CLOSING_SOON_SECONDS: 7200,
      INBOX_OUTBOX_STALE_AFTER_SECONDS: 120,
      STORAGE_FORCE_PATH_STYLE: false,
      INBOX_SIGNED_URL_TTL_SECONDS: 300,
      INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS: 600,
    });
  });

  it('treats blank optional credentials as unconfigured', () => {
    const env = parseEnv({ ...requiredEnv, MAILEROO_SENDING_KEY: '', GOOGLE_CLIENT_ID: ' ' });
    expect(env.MAILEROO_SENDING_KEY).toBeUndefined();
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
  });

  it('requires a valid sender address and sending key together', () => {
    const keyed = { ...requiredEnv, MAILEROO_SENDING_KEY: 'test-key' };
    expect(() => parseEnv(keyed)).toThrow('MAIL_FROM_EMAIL');
    expect(() => parseEnv({ ...requiredEnv, MAIL_FROM_EMAIL: 'mail@example.test' })).toThrow(
      'MAILEROO_SENDING_KEY'
    );
    expect(() => parseEnv({ ...keyed, MAIL_FROM_EMAIL: 'bad' })).toThrow();
    expect(parseEnv({ ...keyed, MAIL_FROM_EMAIL: 'mail@example.test' }).MAIL_FROM_EMAIL).toBe(
      'mail@example.test'
    );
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

const inboxEnabledEnv = {
  META_APP_ID: 'test-app-id',
  META_APP_SECRET: 'test-app-secret',
  META_WEBHOOK_VERIFY_TOKEN: 'test-verify-token',
  META_GRAPH_API_VERSION: 'v23.0',
  INBOX_SECRETS_ENCRYPTION_KEY: 'test-key-material',
  INBOX_SECRETS_KEY_ID: 'k1',
};

describe('parseEnv inbox names', () => {
  it('treats blank inbox names as unset', () => {
    const env = parseEnv({
      ...requiredEnv,
      META_APP_ID: '',
      STORAGE_ENDPOINT: ' ',
      INBOX_WEBHOOK_MAX_BYTES: '',
    });
    expect(env.META_APP_ID).toBeUndefined();
    expect(env.STORAGE_ENDPOINT).toBeUndefined();
    expect(env.INBOX_WEBHOOK_MAX_BYTES).toBeUndefined();
  });

  it('parses configured values', () => {
    const env = parseEnv({
      ...requiredEnv,
      INBOX_LOOPS_ENABLED: 'true',
      ...inboxEnabledEnv,
      INBOX_WEBHOOK_MAX_BYTES: '1048576',
      STORAGE_FORCE_PATH_STYLE: 'true',
      STORAGE_ENDPOINT: 'https://storage.example.test',
    });
    expect(env.INBOX_LOOPS_ENABLED).toBe(true);
    expect(env.INBOX_WEBHOOK_MAX_BYTES).toBe(1048576);
    expect(env.STORAGE_FORCE_PATH_STYLE).toBe(true);
  });

  it('keeps order creation gated off unless ORDERS_CREATE_ENABLED is explicitly true', () => {
    expect(isOrderCreateEnabled(parseEnv(requiredEnv))).toBe(false);
    expect(isOrderCreateEnabled(parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: '' }))).toBe(
      false
    );
    expect(isOrderCreateEnabled(parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: 'false' }))).toBe(
      false
    );
    expect(
      isOrderCreateEnabled(
        parseEnv({ ...requiredEnv, ...inboxEnabledEnv, INBOX_LOOPS_ENABLED: 'true' })
      )
    ).toBe(false);
    expect(isOrderCreateEnabled(parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: 'true' }))).toBe(
      true
    );
    expect(() => parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: 'yes' })).toThrow();
  });

  it('keeps manual order creation off unless ORDERS_MANUAL_CREATE_ENABLED is explicitly true, independent of ORDERS_CREATE_ENABLED', () => {
    expect(isManualOrderCreateEnabled(parseEnv(requiredEnv))).toBe(false);
    expect(
      isManualOrderCreateEnabled(parseEnv({ ...requiredEnv, ORDERS_MANUAL_CREATE_ENABLED: '' }))
    ).toBe(false);
    expect(
      isManualOrderCreateEnabled(
        parseEnv({ ...requiredEnv, ORDERS_MANUAL_CREATE_ENABLED: 'false' })
      )
    ).toBe(false);
    const shared = parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: 'true' });
    expect(isOrderCreateEnabled(shared)).toBe(true);
    expect(isManualOrderCreateEnabled(shared)).toBe(false);
    const manual = parseEnv({ ...requiredEnv, ORDERS_MANUAL_CREATE_ENABLED: 'true' });
    expect(isManualOrderCreateEnabled(manual)).toBe(true);
    expect(isOrderCreateEnabled(manual)).toBe(false);
    expect(() => parseEnv({ ...requiredEnv, ORDERS_MANUAL_CREATE_ENABLED: 'yes' })).toThrow();
  });

  it('keeps stock adjustment gated off unless STOCK_ADJUST_ENABLED is explicitly true, independent of product creation', () => {
    expect(isStockAdjustEnabled(parseEnv(requiredEnv))).toBe(false);
    expect(isStockAdjustEnabled(parseEnv({ ...requiredEnv, CATALOG_WRITES_ENABLED: 'true' }))).toBe(
      false
    );
    expect(isStockAdjustEnabled(parseEnv({ ...requiredEnv, STOCK_ADJUST_ENABLED: 'true' }))).toBe(
      true
    );
    expect(isCatalogWritesEnabled(parseEnv({ ...requiredEnv, STOCK_ADJUST_ENABLED: 'true' }))).toBe(
      false
    );
    expect(() => parseEnv({ ...requiredEnv, STOCK_ADJUST_ENABLED: 'yes' })).toThrow();
  });

  it('keeps product creation gated off unless CATALOG_WRITES_ENABLED is explicitly true', () => {
    expect(isCatalogWritesEnabled(parseEnv(requiredEnv))).toBe(false);
    expect(isCatalogWritesEnabled(parseEnv({ ...requiredEnv, CATALOG_WRITES_ENABLED: '' }))).toBe(
      false
    );
    expect(
      isCatalogWritesEnabled(parseEnv({ ...requiredEnv, CATALOG_WRITES_ENABLED: 'false' }))
    ).toBe(false);
    expect(
      isCatalogWritesEnabled(parseEnv({ ...requiredEnv, ORDERS_CREATE_ENABLED: 'true' }))
    ).toBe(false);
    expect(
      isCatalogWritesEnabled(parseEnv({ ...requiredEnv, CATALOG_WRITES_ENABLED: 'true' }))
    ).toBe(true);
    expect(() => parseEnv({ ...requiredEnv, CATALOG_WRITES_ENABLED: 'yes' })).toThrow();
  });

  it('keeps the outbound sender off unless it is explicitly enabled', () => {
    const loopsOnly = parseEnv({ ...requiredEnv, ...inboxEnabledEnv, INBOX_LOOPS_ENABLED: 'true' });
    expect(loopsOnly.INBOX_LOOPS_ENABLED).toBe(true);
    expect(loopsOnly.INBOX_OUTBOUND_SENDER_ENABLED).toBe(false);
    expect(isOutboundSenderEnabled(loopsOnly)).toBe(false);
    const both = parseEnv({
      ...requiredEnv,
      ...inboxEnabledEnv,
      INBOX_LOOPS_ENABLED: 'true',
      INBOX_OUTBOUND_SENDER_ENABLED: 'true',
    });
    expect(isOutboundSenderEnabled(both)).toBe(true);
  });

  it('rejects the outbound sender without the loops or its configuration', () => {
    expect(() =>
      parseEnv({ ...requiredEnv, ...inboxEnabledEnv, INBOX_OUTBOUND_SENDER_ENABLED: 'true' })
    ).toThrow('INBOX_OUTBOUND_SENDER_ENABLED requires INBOX_LOOPS_ENABLED.');
    expect(() => parseEnv({ ...requiredEnv, INBOX_OUTBOUND_SENDER_ENABLED: 'true' })).toThrow(
      /requires INBOX_LOOPS_ENABLED/
    );
    expect(() => parseEnv({ ...requiredEnv, INBOX_OUTBOUND_SENDER_ENABLED: 'yes' })).toThrow();
  });

  it('names what the enabled sender is missing', () => {
    const base = {
      ...requiredEnv,
      INBOX_LOOPS_ENABLED: 'true',
      INBOX_OUTBOUND_SENDER_ENABLED: 'true',
    };
    const { META_GRAPH_API_VERSION: _version, ...withoutVersion } = inboxEnabledEnv;
    // The loops check reports first; the sender check stands on its own too.
    expect(() => parseEnv({ ...base, ...withoutVersion })).toThrow(/not set/);
    expect(() =>
      assertInboxEnv({
        ...parseEnv({ ...requiredEnv, ...inboxEnabledEnv }),
        INBOX_LOOPS_ENABLED: true,
        INBOX_OUTBOUND_SENDER_ENABLED: true,
        META_GRAPH_API_VERSION: undefined,
      })
    ).toThrow(
      /INBOX_OUTBOUND_SENDER_ENABLED is on but these names are not set: META_GRAPH_API_VERSION\./
    );
  });

  it('fails visibly when INBOX_LOOPS_ENABLED is set without the required names', () => {
    expect(() => parseEnv({ ...requiredEnv, INBOX_LOOPS_ENABLED: 'true' })).toThrow(
      /META_APP_ID, META_APP_SECRET, META_WEBHOOK_VERIFY_TOKEN, META_GRAPH_API_VERSION, INBOX_SECRETS_ENCRYPTION_KEY, INBOX_SECRETS_KEY_ID/
    );
  });

  it('names only the missing required names', () => {
    const { META_APP_SECRET: _omitted, ...partial } = inboxEnabledEnv;
    expect(() => parseEnv({ ...requiredEnv, ...partial, INBOX_LOOPS_ENABLED: 'true' })).toThrow(
      /not set: META_APP_SECRET\./
    );
  });

  it.each([
    [{ INBOX_SECRETS_ENCRYPTION_KEY: 'key-only' }],
    [{ INBOX_SECRETS_KEY_ID: 'k1' }],
    [{ INSTAGRAM_APP_ID: 'id-only' }],
    [{ STORAGE_BUCKET: 'bucket-only' }],
    [{ STORAGE_ACCESS_KEY_ID: 'id', STORAGE_SECRET_ACCESS_KEY: 'secret' }],
  ])('requires grouped names together: %j', (partial) => {
    expect(() => parseEnv({ ...requiredEnv, ...partial })).toThrow('together');
  });

  it('accepts complete groups', () => {
    expect(() =>
      parseEnv({
        ...requiredEnv,
        INSTAGRAM_APP_ID: 'id',
        INSTAGRAM_APP_SECRET: 'secret',
        STORAGE_BUCKET: 'bucket',
        STORAGE_ACCESS_KEY_ID: 'id',
        STORAGE_SECRET_ACCESS_KEY: 'secret',
      })
    ).not.toThrow();
  });

  it.each([
    ['INBOX_LOOPS_ENABLED', 'yes'],
    ['META_GRAPH_API_VERSION', '23'],
    ['STORAGE_ENDPOINT', 'not a url'],
    ['STORAGE_FORCE_PATH_STYLE', '1'],
    ['INBOX_WINDOW_SAFETY_MARGIN_SECONDS', '-1'],
    ['INBOX_OUTBOX_STALE_AFTER_SECONDS', '0'],
    ['INBOX_WEBHOOK_MAX_BYTES', 'abc'],
    ['PUBLIC_API_URL', 'ftp://example.test'],
  ])('rejects an invalid %s', (key, value) => {
    expect(() => parseEnv({ ...requiredEnv, [key]: value })).toThrow();
  });
});

describe('inbox env helpers', () => {
  it('reports the inbox as enabled only when the loops are on', () => {
    expect(isInboxEnabled({ INBOX_LOOPS_ENABLED: false })).toBe(false);
    expect(isInboxEnabled({ INBOX_LOOPS_ENABLED: true })).toBe(true);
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
