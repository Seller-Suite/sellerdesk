import { createApp } from '../../../src/app';
import type { StoredUser, UserRepository } from '../../../src/modules/auth/types';

const origin = 'http://localhost:8081';

function createMemoryRepository(): UserRepository & { rows: StoredUser[] } {
  const rows: StoredUser[] = [];

  return {
    rows,
    async create(input) {
      if (rows.some((row) => row.email === input.email)) {
        return null;
      }

      const row: StoredUser = {
        id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`,
        name: input.name,
        email: input.email,
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      };
      rows.push(row);

      return row;
    },
    async list(limit) {
      return rows.slice(0, limit);
    },
  };
}

function createTestApp(users: UserRepository = createMemoryRepository()) {
  return createApp({ corsOrigins: [origin], users });
}

function postUser(app: ReturnType<typeof createTestApp>, body: unknown) {
  return app.request('/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /auth', () => {
  it('creates a user and returns 201 with a normalized email', async () => {
    const repository = createMemoryRepository();
    const response = await postUser(createTestApp(repository), {
      name: ' Asha Rao ',
      email: 'Asha@Example.com',
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Asha Rao',
      email: 'asha@example.com',
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    expect(repository.rows).toHaveLength(1);
  });

  it('returns 400 with field errors for invalid input', async () => {
    const response = await postUser(createTestApp(), { name: '', email: 'nope' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.fields.name).toEqual(['Name is required']);
    expect(body.error.fields.email).toEqual(['Enter a valid email address']);
  });

  it('returns 400 for malformed JSON', async () => {
    const response = await createTestApp().request('/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });

    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('http_error');
  });

  it('returns 413 when the body is too large', async () => {
    const response = await postUser(createTestApp(), {
      name: 'a'.repeat(20 * 1024),
      email: 'asha@example.com',
    });

    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe('payload_too_large');
  });

  it('returns 409 when the email already exists', async () => {
    const app = createTestApp();

    await postUser(app, { name: 'Asha', email: 'asha@example.com' });
    const response = await postUser(app, { name: 'Other', email: 'ASHA@example.com' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: 'email_taken', message: 'This email is already registered' },
    });
  });

  it('returns 500 without leaking internals when storage fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing: UserRepository = {
      create: async () => {
        throw new Error('connection to db.internal:5432 refused');
      },
      list: async () => [],
    };
    const response = await postUser(createTestApp(failing), {
      name: 'Asha',
      email: 'asha@example.com',
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong' },
    });
    expect(consoleError).toHaveBeenCalledWith('Unhandled API error:', 'Error');
    consoleError.mockRestore();
  });
});

describe('GET /auth', () => {
  it('lists saved users', async () => {
    const app = createTestApp();

    await postUser(app, { name: 'Asha', email: 'asha@example.com' });
    const response = await app.request('/auth');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.users).toHaveLength(1);
    expect(body.users[0].email).toBe('asha@example.com');
  });

  it('returns an empty list when nothing is saved', async () => {
    const response = await createTestApp().request('/auth');

    expect(await response.json()).toEqual({ users: [] });
  });
});

describe('app', () => {
  it('reports health', async () => {
    const response = await createTestApp().request('/health');

    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('allows the configured CORS origin only', async () => {
    const app = createTestApp();
    const allowed = await app.request('/health', { headers: { Origin: origin } });
    const blocked = await app.request('/health', { headers: { Origin: 'http://evil.test' } });

    expect(allowed.headers.get('access-control-allow-origin')).toBe(origin);
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull();
  });
});
