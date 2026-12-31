import { AUTH_ERROR_MESSAGES, AUTH_ERROR_CODES } from '@repo/contracts';

import { AUTH_NETWORK_ERROR_MESSAGE } from '../src/constants';
import {
  adminReadScopeKey,
  describeAuthError,
  formatCountdown,
  formatMinutes,
  sanitizeCodeDigits,
  toFieldValidation,
  wholeMinutesRoundedUp,
} from '../src/utils';

describe('formatCountdown', () => {
  it('formats seconds as mm:ss and treats negative values as zero', () => {
    expect(formatCountdown(30)).toBe('00:30');
    expect(formatCountdown(14 * 60 + 59)).toBe('14:59');
    expect(formatCountdown(-5)).toBe('00:00');
    expect(formatCountdown(65.9)).toBe('01:05');
  });
});

describe('formatMinutes', () => {
  it('uses the singular noun only for one minute', () => {
    expect(formatMinutes(1)).toBe('1 minute');
    expect(formatMinutes(15)).toBe('15 minutes');
  });
});

describe('wholeMinutesRoundedUp', () => {
  it('rounds partial minutes up and never returns a negative count', () => {
    expect(wholeMinutesRoundedUp(900)).toBe(15);
    expect(wholeMinutesRoundedUp(61)).toBe(2);
    expect(wholeMinutesRoundedUp(-10)).toBe(0);
  });
});

describe('sanitizeCodeDigits', () => {
  it('keeps only the first six digits of pasted text', () => {
    expect(sanitizeCodeDigits(' 482-916 999 ')).toBe('482916');
    expect(sanitizeCodeDigits('no digits')).toBe('');
  });
});

describe('describeAuthError', () => {
  it('prefers a screen override, then shared network copy, then the contracts text', () => {
    expect(
      describeAuthError(
        { code: AUTH_ERROR_CODES.INVALID_CODE, message: 'x' },
        { [AUTH_ERROR_CODES.INVALID_CODE]: 'Screen copy' }
      )
    ).toBe('Screen copy');
    expect(describeAuthError({ code: AUTH_ERROR_CODES.NETWORK_ERROR, message: 'x' })).toBe(
      AUTH_NETWORK_ERROR_MESSAGE
    );
    expect(describeAuthError({ code: AUTH_ERROR_CODES.UNKNOWN, message: 'x' })).toBe(
      AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN]
    );
  });
});

describe('toFieldValidation', () => {
  it('returns true for a valid result and the first issue message otherwise', () => {
    expect(toFieldValidation({ success: true })).toBe(true);
    expect(
      toFieldValidation({
        success: false,
        error: { issues: [{ message: 'First' }, { message: 'Second' }] },
      })
    ).toBe('First');
  });

  it('falls back to a generic message when no issue is reported', () => {
    expect(toFieldValidation({ success: false })).toBe('Enter a valid value.');
  });
});

describe('adminReadScopeKey', () => {
  it('differs when the account, session or client revision differs', () => {
    const base = { adminId: 'a', sessionId: 's', clientRevision: 0 };
    const keys = [
      adminReadScopeKey(base),
      adminReadScopeKey({ ...base, adminId: 'b' }),
      adminReadScopeKey({ ...base, sessionId: 't' }),
      adminReadScopeKey({ ...base, clientRevision: 1 }),
    ];
    expect(new Set(keys).size).toBe(4);
    expect(adminReadScopeKey({ ...base })).toBe(keys[0]);
  });
});
