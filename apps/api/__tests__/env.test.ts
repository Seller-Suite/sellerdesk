import { parseCorsOrigins, parseEnv } from '../src/env';

describe('parseEnv', () => {
  it('applies defaults for optional values', () => {
    const env = parseEnv({ DATABASE_URL: 'postgres://localhost/example' });

    expect(env).toEqual({
      DATABASE_URL: 'postgres://localhost/example',
      API_PORT: 3001,
      CORS_ORIGIN: 'http://localhost:8081',
    });
  });

  it('coerces the port from a string', () => {
    const env = parseEnv({ DATABASE_URL: 'postgres://localhost/example', API_PORT: '4000' });

    expect(env.API_PORT).toBe(4000);
  });

  it('fails when DATABASE_URL is missing', () => {
    expect(() => parseEnv({})).toThrow();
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
