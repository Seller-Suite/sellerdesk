import {
  apiErrorSchema,
  emailAddressSchema,
  INVALID_EMAIL_MESSAGE,
  INVALID_IDENTIFIER_MESSAGE,
  isUndeliverableEmail,
  newPasswordSchema,
  PASSWORD_MAX_LENGTH_MESSAGE,
  PASSWORD_MISMATCH_MESSAGE,
  PASSWORD_POLICY_MESSAGE,
  passwordRequirements,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  socialProviders,
  verificationCodeSchema,
  verifyEmailCodeSchema,
  verifyRecoveryCodeSchema,
  VERIFICATION_CODE_MESSAGE,
  authEmailSchema,
  userSchema,
  usernameSchema,
  UserRole,
  MIN_PASSWORD_LENGTH,
  OTP_LENGTH,
} from '../src';

/** Returns the first issue message from a failed parse, or undefined when parsing succeeds. */
function firstIssueMessage(result: {
  success: boolean;
  error?: { issues: { message: string }[] };
}) {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

describe('newPasswordSchema', () => {
  it('accepts exactly eight characters with a letter and a number', () => {
    expect(newPasswordSchema.safeParse('abcdef12').success).toBe(true);
  });

  it('accepts a password at the maximum length', () => {
    expect(newPasswordSchema.safeParse(`a1${'b'.repeat(126)}`).success).toBe(true);
  });

  it.each([
    ['too short', 'abc1234'],
    ['missing a digit', 'abcdefgh'],
    ['missing a letter', '12345678'],
    ['only emoji and digits', '1234😀😀😀😀'],
  ])('rejects a password that is %s with the policy message', (_label, password) => {
    expect(firstIssueMessage(newPasswordSchema.safeParse(password))).toBe(
      'Use at least 8 characters, including a letter and number.'
    );
  });

  it('rejects a password over 128 characters with the length message', () => {
    expect(firstIssueMessage(newPasswordSchema.safeParse(`a1${'b'.repeat(127)}`))).toBe(
      PASSWORD_MAX_LENGTH_MESSAGE
    );
  });

  it('exports the policy message under the legacy name', () => {
    expect(passwordRequirements).toBe(PASSWORD_POLICY_MESSAGE);
    expect(MIN_PASSWORD_LENGTH).toBe(8);
  });
});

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

describe('signInSchema', () => {
  it('routes an email identifier to the email method', () => {
    expect(signInSchema.parse({ identifier: ' Asha@Example.com ', password: 'x' })).toEqual({
      identifier: { method: 'email', email: 'asha@example.com' },
      password: 'x',
    });
  });

  it('routes a non-email identifier to the username method', () => {
    expect(signInSchema.parse({ identifier: 'Asha_01', password: 'x' })).toEqual({
      identifier: { method: 'username', username: 'asha_01' },
      password: 'x',
    });
  });

  it('reports the email message for an identifier with an invalid email', () => {
    expect(firstIssueMessage(signInSchema.safeParse({ identifier: 'a@', password: 'x' }))).toBe(
      INVALID_EMAIL_MESSAGE
    );
  });

  it('reports the identifier message when the identifier is neither a valid email nor username', () => {
    expect(
      firstIssueMessage(signInSchema.safeParse({ identifier: 'no spaces', password: 'x' }))
    ).toBe(INVALID_IDENTIFIER_MESSAGE);
  });

  it('requires both fields', () => {
    expect(firstIssueMessage(signInSchema.safeParse({ identifier: '', password: 'x' }))).toBe(
      'Enter your email or username.'
    );
    expect(firstIssueMessage(signInSchema.safeParse({ identifier: 'asha', password: '' }))).toBe(
      'Enter your password.'
    );
  });
});

describe('signUpSchema', () => {
  it('accepts email and password without a display name', () => {
    expect(signUpSchema.parse({ email: 'Asha@Example.com', password: 'abcdef12' })).toEqual({
      email: 'asha@example.com',
      password: 'abcdef12',
    });
  });

  it('keeps a trimmed optional display name', () => {
    expect(
      signUpSchema.parse({ email: 'asha@example.com', password: 'abcdef12', displayName: ' Asha ' })
    ).toMatchObject({ displayName: 'Asha' });
  });

  it('rejects an overlong display name and a weak password', () => {
    expect(
      firstIssueMessage(
        signUpSchema.safeParse({
          email: 'asha@example.com',
          password: 'abcdef12',
          displayName: 'a'.repeat(101),
        })
      )
    ).toBe('Name is too long');
    expect(
      firstIssueMessage(signUpSchema.safeParse({ email: 'asha@example.com', password: 'abcdefgh' }))
    ).toBe(PASSWORD_POLICY_MESSAGE);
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
    expect(verifyRecoveryCodeSchema.parse(input)).toEqual(input);
  });
});

describe('resetPasswordSchema', () => {
  const base = {
    email: 'asha@example.com',
    code: '123456',
    newPassword: 'abcdef12',
    confirmPassword: 'abcdef12',
  };

  it('accepts a matching password and confirmation', () => {
    expect(resetPasswordSchema.parse(base)).toEqual(base);
  });

  it('rejects a confirmation that does not match, pointing at the confirmation field', () => {
    const result = resetPasswordSchema.safeParse({ ...base, confirmPassword: 'abcdef13' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(PASSWORD_MISMATCH_MESSAGE);
    expect(result.error?.issues[0]?.path).toEqual(['confirmPassword']);
  });

  it('rejects a new password that breaks the policy', () => {
    expect(
      firstIssueMessage(
        resetPasswordSchema.safeParse({
          ...base,
          newPassword: 'abcdefgh',
          confirmPassword: 'abcdefgh',
        })
      )
    ).toBe(PASSWORD_POLICY_MESSAGE);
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
