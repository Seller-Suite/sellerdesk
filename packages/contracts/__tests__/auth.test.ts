import { apiErrorSchema, createUserSchema, newPasswordSchema, userSchema } from '../src/auth';

import { UserRole } from '../src/enums';

describe('createUserSchema', () => {
  it('trims the name and normalizes the email', () => {
    const result = createUserSchema.parse({ name: '  Asha Rao ', email: '  Asha@Example.COM ' });

    expect(result).toEqual({ name: 'Asha Rao', email: 'asha@example.com' });
  });

  it('rejects a blank name', () => {
    const result = createUserSchema.safeParse({ name: '   ', email: 'asha@example.com' });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Name is required');
  });

  it('rejects a name that is too long', () => {
    const result = createUserSchema.safeParse({ name: 'a'.repeat(101), email: 'asha@example.com' });

    expect(result.error?.issues[0]?.message).toBe('Name is too long');
  });

  it('rejects an invalid email', () => {
    const result = createUserSchema.safeParse({ name: 'Asha', email: 'not-an-email' });

    expect(result.error?.issues[0]?.message).toBe('Enter a valid email address.');
  });

  it('rejects an email that is too long', () => {
    const result = createUserSchema.safeParse({
      name: 'Asha',
      email: `${'a'.repeat(250)}@example.com`,
    });

    expect(result.error?.issues[0]?.message).toBe('Email is too long');
  });
});

describe('userSchema', () => {
  it('accepts a serialized user', () => {
    const user = {
      id: '0b9c1c9e-6f0e-4a63-a6c3-3e9f1f8a2a11',
      name: 'Asha',
      email: 'asha@example.com',
      createdAt: '2026-12-01T10:00:00.000Z',
      emailVerified: false,
      role: UserRole.USER,
    };

    expect(userSchema.parse(user)).toEqual(user);
  });
});

describe('apiErrorSchema', () => {
  it('accepts the shared error envelope', () => {
    const body = { error: { code: 'email_taken', message: 'Taken' } };

    expect(apiErrorSchema.parse(body)).toEqual(body);
  });

  it('rejects other shapes', () => {
    expect(apiErrorSchema.safeParse({ message: 'nope' }).success).toBe(false);
  });
});

describe('newPasswordSchema', () => {
  it('accepts exactly eight characters with all four character types', () => {
    expect(newPasswordSchema.safeParse('Abcdef1!').success).toBe(true);
  });

  it.each(['Abcde1!', 'abcdef1!', 'ABCDEF1!', 'Abcdefg!', 'Abcdef12', 'Abcde1  ', 'Aa1😀😀😀'])(
    'rejects a password that misses a requirement (%s)',
    (password) => {
      expect(newPasswordSchema.safeParse(password).success).toBe(false);
    }
  );
});
