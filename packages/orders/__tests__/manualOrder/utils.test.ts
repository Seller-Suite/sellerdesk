import { ApiError } from '@repo/api-client';

import { CUSTOMER_PICKER_REQUIRED_PERMISSIONS } from '../../src/manualOrder/constants';
import {
  buildCustomerSearchBody,
  canUseCustomerPicker,
  classifyCustomerSearchFailure,
  describeCustomerSearchFailure,
  formatMaskedPhone,
  isCustomerAccessRefusal,
  isCustomerSearchRetryable,
} from '../../src/manualOrder/utils';

import { buildPickerScope } from './utils/pickerApi';

describe('canUseCustomerPicker', () => {
  it('allows a complete scope holding every required permission', () => {
    expect(canUseCustomerPicker(buildPickerScope())).toBe(true);
  });

  it.each(CUSTOMER_PICKER_REQUIRED_PERMISSIONS)('refuses a scope without %s', (missing) => {
    const permissions = CUSTOMER_PICKER_REQUIRED_PERMISSIONS.filter((item) => item !== missing);
    expect(canUseCustomerPicker(buildPickerScope({ permissions }))).toBe(false);
  });

  it('refuses a scope with no user or no workspace', () => {
    expect(canUseCustomerPicker(buildPickerScope({ userId: '' }))).toBe(false);
    expect(canUseCustomerPicker(buildPickerScope({ workspaceId: '' }))).toBe(false);
  });
});

describe('buildCustomerSearchBody', () => {
  it('sends the trimmed text once it has at least three characters', () => {
    expect(buildCustomerSearchBody('  Asha ')).toEqual({ ok: true, body: { search: 'Asha' } });
  });

  it.each(['', '  ', 'ab', ' ab ', 'a\nb\n', 'a'.repeat(121)])('refuses %j', (draft) => {
    expect(buildCustomerSearchBody(draft)).toEqual({ ok: false });
  });
});

describe('failure handling', () => {
  const apiError = (status: number) => new ApiError(status, 'code', 'Server text.');

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'notFound'],
    [422, 'invalid'],
    [503, 'gate'],
    [500, 'unknown'],
  ] as const)('maps status %i to %s', (status, kind) => {
    expect(classifyCustomerSearchFailure(apiError(status))).toBe(kind);
  });

  it('maps a transport failure to network and anything else to unknown', () => {
    expect(classifyCustomerSearchFailure(new TypeError('fetch failed'))).toBe('network');
    expect(classifyCustomerSearchFailure(new Error('boom'))).toBe('unknown');
  });

  it('treats only 401, 403 and 404 as lost access, and only network or unknown as retryable', () => {
    expect(isCustomerAccessRefusal('unauthorized')).toBe(true);
    expect(isCustomerAccessRefusal('forbidden')).toBe(true);
    expect(isCustomerAccessRefusal('notFound')).toBe(true);
    expect(isCustomerAccessRefusal('gate')).toBe(false);
    expect(isCustomerSearchRetryable('network')).toBe(true);
    expect(isCustomerSearchRetryable('unknown')).toBe(true);
    expect(isCustomerSearchRetryable('gate')).toBe(false);
    expect(isCustomerSearchRetryable('forbidden')).toBe(false);
  });

  it('describes a failure with local copy, never the server message', () => {
    expect(describeCustomerSearchFailure('gate')).not.toContain('Server text');
    expect(describeCustomerSearchFailure('forbidden')).toContain('cannot look up customers');
  });
});

describe('formatMaskedPhone', () => {
  it('shows only the last four digits, or a note when there is no phone', () => {
    expect(formatMaskedPhone('4321')).toBe('Phone ending 4321');
    expect(formatMaskedPhone(null)).toBe('No phone number on file');
  });
});
