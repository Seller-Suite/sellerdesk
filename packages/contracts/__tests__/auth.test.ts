import {
  apiErrorSchema,
  emailAddressSchema,
  INVALID_EMAIL_MESSAGE,
  isUndeliverableEmail,
  socialProviders,
  verificationCodeSchema,
  verifyEmailCodeSchema,
  VERIFICATION_CODE_MESSAGE,
  authEmailSchema,
  userSchema,
  usernameSchema,
  UserRole,
  OTP_LENGTH,
} from '../src';

/** Returns the first issue message from a failed parse, or undefined when parsing succeeds. */
function firstIssueMessage(result: {
  success: boolean;
  error?: { issues: { message: string }[] };
}) {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

describe('emailAddressSchema and authEmailSchema', () => {
  it('normalizes the email and reports the shared invalid-email message', () => {
    expect(emailAddressSchema.parse('  Asha@Example.COM ')).toBe('asha@example.com');
    expect(firstIssueMessage(emailAddressSchema.safeParse('not-an-email'))).toBe(
      INVALID_EMAIL_MESSAGE
    );
    expect(INVALID_EMAIL_MESSAGE).toBe('Enter a valid email address.');
  });

  it('rejects addresses under the reserved .invalid suffix in any case', () => {
    for (const email of ['a@facebook.invalid', ' A@Facebook.INVALID ', 'a+b@x.y.invalid']) {
      expect(firstIssueMessage(emailAddressSchema.safeParse(email))).toBe(INVALID_EMAIL_MESSAGE);
    }
    expect(emailAddressSchema.parse('a@invalid.com')).toBe('a@invalid.com');
  });

  it('detects undeliverable addresses only by their domain suffix', () => {
    expect(isUndeliverableEmail('123+abc@facebook.invalid')).toBe(true);
    expect(isUndeliverableEmail('asha@example.com')).toBe(false);
    expect(isUndeliverableEmail('asha@invalid.com')).toBe(false);
  });

  it('rejects an email that is too long', () => {
    expect(firstIssueMessage(emailAddressSchema.safeParse(`${'a'.repeat(250)}@example.com`))).toBe(
      'Email is too long'
    );
  });

  it('wraps the email in an object for code and recovery requests', () => {
    expect(authEmailSchema.parse({ email: 'Asha@Example.com' })).toEqual({
      email: 'asha@example.com',
    });
  });
});

describe('usernameSchema', () => {
  it('lowercases a valid username and rejects invalid ones', () => {
    expect(usernameSchema.parse(' Asha_01 ')).toBe('asha_01');
    expect(usernameSchema.safeParse('ab').success).toBe(false);
  });
});

describe('verification code schemas', () => {
  it('accepts exactly six digits and trims surrounding spaces', () => {
    expect(OTP_LENGTH).toBe(6);
    expect(verificationCodeSchema.parse(' 123456 ')).toBe('123456');
  });

  it.each(['12345', '1234567', '12a456', ''])('rejects the code %j', (code) => {
    expect(firstIssueMessage(verificationCodeSchema.safeParse(code))).toBe(
      VERIFICATION_CODE_MESSAGE
    );
  });

  it('pairs the email with the code for verification and recovery', () => {
    const input = { email: 'asha@example.com', code: '654321' };
    expect(verifyEmailCodeSchema.parse(input)).toEqual(input);
  });
});

describe('socialProviders', () => {
  it('recognises the supported provider identifiers', () => {
    expect(socialProviders).toEqual(['google', 'facebook']);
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

  it('accepts the optional retry delay and field errors on the error object', () => {
    const body = {
      error: {
        code: 'validation_failed',
        message: 'Invalid',
        retryAfterSeconds: 30,
        fields: { email: 'Enter a valid email address.', limit: 5 },
      },
    };

    expect(apiErrorSchema.parse(body)).toEqual(body);
  });

  it('rejects other shapes', () => {
    expect(apiErrorSchema.safeParse({ message: 'nope' }).success).toBe(false);
    expect(apiErrorSchema.safeParse({ code: 'flat', message: 'nope' }).success).toBe(false);
  });
});
