import { resolveCodeEntryContentKey } from '../../src/screens/utils';

describe('resolveCodeEntryContentKey', () => {
  it('shows the too-many-attempts frame while a lockout is active', () => {
    expect(
      resolveCodeEntryContentKey(
        { lockout: { key: 1, retryAfterSeconds: 900 }, status: 'incorrect' },
        'verifyEmail'
      )
    ).toBe('tooManyAttempts');
  });

  it('shows the incorrect-code frame for a wrong code', () => {
    expect(
      resolveCodeEntryContentKey({ lockout: undefined, status: 'incorrect' }, 'verifyEmail')
    ).toBe('incorrectCode');
  });

  it('shows the expired-code frame for an expired code', () => {
    expect(
      resolveCodeEntryContentKey({ lockout: undefined, status: 'expired' }, 'verifyRecoveryCode')
    ).toBe('codeExpired');
  });

  it('falls back to the screen default frame otherwise', () => {
    expect(
      resolveCodeEntryContentKey({ lockout: undefined, status: 'default' }, 'verifyRecoveryCode')
    ).toBe('verifyRecoveryCode');
  });
});
