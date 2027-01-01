import { ApiError } from '@repo/api-client';
import { AccessibilityInfo, Platform } from 'react-native';

import {
  CREATE_WORKSPACE_FALLBACK_MESSAGE,
  CREATE_WORKSPACE_NETWORK_MESSAGE,
} from '@/workspaces/constants';
import {
  focusStepHeading,
  formatOnboardingAccount,
  getDeviceTimezone,
  shouldRetryCreateWorkspace,
  getDeviceCountry,
  getRegionFromLocale,
  toWorkspaceSetupError,
} from '@/workspaces/utils';

describe('shouldRetryCreateWorkspace', () => {
  it('retries a network failure', () => {
    expect(shouldRetryCreateWorkspace(0, new TypeError('Network request failed'))).toBe(true);
  });

  it('retries a server error', () => {
    expect(shouldRetryCreateWorkspace(0, new ApiError(503, 'internal_error', 'Down'))).toBe(true);
  });

  it.each([400, 403, 409, 422, 429])('does not retry a %s response', (status) => {
    expect(shouldRetryCreateWorkspace(0, new ApiError(status, 'x', 'No'))).toBe(false);
  });

  it('does not retry an invalid response body or an unknown error', () => {
    expect(shouldRetryCreateWorkspace(0, new SyntaxError('Unexpected token'))).toBe(false);
    expect(shouldRetryCreateWorkspace(0, new Error('boom'))).toBe(false);
  });

  it('stops after the bounded number of retries', () => {
    expect(shouldRetryCreateWorkspace(1, new TypeError('x'))).toBe(true);
    expect(shouldRetryCreateWorkspace(2, new TypeError('x'))).toBe(false);
  });
});

describe('toWorkspaceSetupError', () => {
  it('marks a network failure so the screen can offer a retry', () => {
    expect(toWorkspaceSetupError(new TypeError('Network request failed'))).toEqual({
      message: CREATE_WORKSPACE_NETWORK_MESSAGE,
      isNetworkError: true,
    });
  });

  it('keeps only string field messages for known form fields', () => {
    const error = new ApiError(422, 'validation_failed', 'Check the form.', {
      fields: { name: 'Enter a business name.', taxId: 'Too long.', timezone: 'Bad', country: 42 },
    });
    expect(toWorkspaceSetupError(error)).toEqual({
      message: 'Check the form.',
      fields: { name: 'Enter a business name.', taxId: 'Too long.' },
    });
  });

  it('shows the server message for a client error without fields', () => {
    expect(toWorkspaceSetupError(new ApiError(429, 'rate_limited', 'Slow down.'))).toEqual({
      message: 'Slow down.',
    });
  });

  it('hides a server error message behind the fallback', () => {
    expect(toWorkspaceSetupError(new ApiError(500, 'internal_error', 'stack trace'))).toEqual({
      message: CREATE_WORKSPACE_FALLBACK_MESSAGE,
    });
  });

  it('uses the fallback for an unknown error', () => {
    expect(toWorkspaceSetupError(new Error('boom'))).toEqual({
      message: CREATE_WORKSPACE_FALLBACK_MESSAGE,
    });
  });
});

describe('getDeviceTimezone', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns the device timezone when the API accepts it', () => {
    jest
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'Europe/London' } as Intl.ResolvedDateTimeFormatOptions);
    expect(getDeviceTimezone()).toBe('Europe/London');
  });

  it('returns nothing for a timezone the API would reject', () => {
    jest
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'Mars/Olympus' } as Intl.ResolvedDateTimeFormatOptions);
    expect(getDeviceTimezone()).toBeUndefined();
  });
});

describe('getRegionFromLocale', () => {
  it('reads the region when Intl.Locale is unavailable', () => {
    const original = Object.getOwnPropertyDescriptor(Intl, 'Locale')!;
    Object.defineProperty(Intl, 'Locale', { ...original, value: undefined });

    try {
      expect(getRegionFromLocale('en-US')).toBe('US');
      expect(getRegionFromLocale('zh-Hant-tw-u-nu-hanidec')).toBe('TW');
      expect(getRegionFromLocale('en-u-nu-latn')).toBeUndefined();
      expect(getRegionFromLocale('en')).toBeUndefined();
    } finally {
      Object.defineProperty(Intl, 'Locale', original);
    }
  });

  it('reads the region of a locale tag', () => {
    expect(getRegionFromLocale('en-IN')).toBe('IN');
    expect(getRegionFromLocale('pt-BR')).toBe('BR');
  });

  it('returns undefined for a tag without a region or a malformed tag', () => {
    expect(getRegionFromLocale('en')).toBeUndefined();
    expect(getRegionFromLocale('not a locale!')).toBeUndefined();
  });
});

describe('getDeviceCountry', () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(globalThis.navigator, 'languages');

  /** Replaces the browser language list for one test. */
  function setBrowserLanguages(languages: readonly string[]) {
    Object.defineProperty(globalThis.navigator, 'languages', {
      configurable: true,
      value: languages,
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalLanguages) {
      Object.defineProperty(globalThis.navigator, 'languages', originalLanguages);
    } else {
      Reflect.deleteProperty(globalThis.navigator, 'languages');
    }
  });

  beforeEach(() => {
    jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'en-GB',
      timeZone: 'UTC',
    } as Intl.ResolvedDateTimeFormatOptions);
  });

  it.each([
    ['Asia/Kolkata', 'IN'],
    ['Asia/Calcutta', 'IN'],
    ['America/Toronto', 'CA'],
    ['America/Vancouver', 'CA'],
    ['Europe/Paris', 'FR'],
    ['Europe/Monaco', 'MC'],
    ['Australia/Perth', 'AU'],
    ['Pacific/Auckland', 'NZ'],
  ])('uses %s to suggest %s over a UK browser language', (timeZone, country) => {
    setBrowserLanguages(['en-GB']);
    jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'en-GB',
      timeZone,
    } as Intl.ResolvedDateTimeFormatOptions);

    expect(getDeviceCountry()).toBe(country);
  });

  it('uses the first browser language that carries a known region', () => {
    setBrowserLanguages(['en', 'fr-CA', 'en-US']);
    expect(getDeviceCountry()).toBe('CA');
  });

  it('skips regions that are not countries', () => {
    setBrowserLanguages(['en-ZZ', 'de-DE']);
    expect(getDeviceCountry()).toBe('DE');
  });

  it('falls back to the device locale when the browser languages have no region', () => {
    setBrowserLanguages(['en']);
    jest
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ locale: 'en-AU' } as Intl.ResolvedDateTimeFormatOptions);
    expect(getDeviceCountry()).toBe('AU');
  });

  it('returns undefined when nothing carries a region, or the device locale cannot be read', () => {
    setBrowserLanguages(['en']);
    jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => {
      throw new Error('no Intl');
    });
    expect(getDeviceCountry()).toBeUndefined();
  });
});

describe('focusStepHeading', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('focuses the heading element on web', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const focus = jest.fn();
    focusStepHeading({ focus }, 'Review your plan');
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('does nothing on web when the target cannot take focus', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    expect(() => focusStepHeading(null, 'Review your plan')).not.toThrow();
  });

  it('announces the step title on native', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    focusStepHeading({ focus: jest.fn() }, 'Review your plan');
    expect(announce).toHaveBeenCalledWith('Review your plan');
  });
});

describe('formatOnboardingAccount', () => {
  it.each([
    [{ name: 'Asha Rao', email: 'asha@example.test' }, 'Asha Rao (asha@example.test)'],
    [{ name: ' Asha Rao ', email: '' }, 'Asha Rao'],
    [{ name: '', email: 'asha@example.test' }, 'asha@example.test'],
    [{ name: 'asha@example.test', email: 'asha@example.test' }, 'asha@example.test'],
    [{}, undefined],
    [undefined, undefined],
  ])('formats %j as %j', (account, expected) => {
    expect(formatOnboardingAccount(account)).toBe(expected);
  });
});
