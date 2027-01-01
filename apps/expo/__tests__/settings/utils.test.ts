import type { BusinessSettings, WorkspaceWriteCapabilities } from '@repo/contracts';

import {
  buildSubmission,
  describeSaveFailure,
  findChangedFields,
  isAccessDenied,
  isFormDirty,
  isSettingsEditSupported,
  isUnknownOutcome,
  isVersionConflict,
  settingsToFormValues,
  toFieldErrors,
  toSettingsEditProof,
} from '@/settings/utils';

jest.mock('@repo/api-client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    fields?: Record<string, unknown>;
    constructor(
      status: number,
      code: string,
      message: string,
      details: { fields?: Record<string, unknown> } = {}
    ) {
      super(message);
      this.status = status;
      this.code = code;
      this.fields = details.fields;
    }
  }
  return { ApiError };
});

// eslint-disable-next-line import/first
import { ApiError } from '@repo/api-client';

const settings: BusinessSettings = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'TEST-ONLY Business',
  timezone: 'Asia/Kolkata',
  category: 'Fashion',
  country: 'IN',
  currency: 'INR',
  description: null,
  websiteUrl: null,
  taxId: 'TEST-TAX',
  companyEmail: null,
  version: '2026-12-30T10:15:30.123Z',
  lockedFields: ['country', 'currency'],
  readiness: { orderCurrencySupported: true, taxIdProvided: true, companyEmailProvided: false },
};

describe('settingsToFormValues', () => {
  it('shows a missing optional value as an empty field', () => {
    expect(settingsToFormValues(settings)).toEqual({
      name: 'TEST-ONLY Business',
      timezone: 'Asia/Kolkata',
      category: 'Fashion',
      description: '',
      websiteUrl: '',
      taxId: 'TEST-TAX',
      companyEmail: '',
    });
  });
});

describe('dirty state', () => {
  it('is clean for the loaded values and for whitespace-only differences', () => {
    const values = settingsToFormValues(settings);
    expect(isFormDirty(settings, values)).toBe(false);
    expect(isFormDirty(settings, { ...values, name: '  TEST-ONLY Business ' })).toBe(false);
    expect(isFormDirty(settings, { ...values, description: '   ' })).toBe(false);
  });

  it('lists exactly the fields that differ', () => {
    const values = { ...settingsToFormValues(settings), name: 'Other', taxId: '' };
    expect(findChangedFields(settings, values)).toEqual(['name', 'taxId']);
    expect(isFormDirty(settings, values)).toBe(true);
  });
});

describe('buildSubmission', () => {
  it('reports nothing to save for an untouched form', () => {
    expect(buildSubmission(settings, settingsToFormValues(settings))).toEqual({
      status: 'unchanged',
    });
  });

  it('sends only changed fields with the loaded version, and clears a blanked optional field', () => {
    const values = { ...settingsToFormValues(settings), name: ' New Name ', taxId: '' };
    expect(buildSubmission(settings, values)).toEqual({
      status: 'ready',
      request: { expectedVersion: settings.version, name: 'New Name', taxId: null },
    });
  });

  it('sends a padded timezone trimmed, and treats padding alone as no change', () => {
    const padded = { ...settingsToFormValues(settings), timezone: '  Asia/Dubai ' };
    expect(buildSubmission(settings, padded)).toEqual({
      status: 'ready',
      request: { expectedVersion: settings.version, timezone: 'Asia/Dubai' },
    });
    const same = { ...settingsToFormValues(settings), timezone: ` ${settings.timezone} ` };
    expect(buildSubmission(settings, same)).toEqual({ status: 'unchanged' });
  });

  it('returns a message per invalid field and sends nothing', () => {
    const values = {
      ...settingsToFormValues(settings),
      name: ' ',
      companyEmail: 'not-an-email',
      websiteUrl: 'example.test',
      timezone: 'Mars/Base',
    };
    const result = buildSubmission(settings, values);
    expect(result.status).toBe('invalid');
    if (result.status !== 'invalid') return;
    expect(Object.keys(result.errors).sort()).toEqual([
      'companyEmail',
      'name',
      'timezone',
      'websiteUrl',
    ]);
  });
});

describe('failure handling', () => {
  it('recognises the stale-version refusal', () => {
    const conflict = new ApiError(409, 'settings_version_conflict', 'Changed.');
    expect(isVersionConflict(conflict)).toBe(true);
    expect(isVersionConflict(new ApiError(409, 'idempotency_conflict', 'x'))).toBe(false);
    expect(isVersionConflict(new Error('x'))).toBe(false);
    expect(describeSaveFailure(conflict)).toEqual({ kind: 'conflict' });
  });

  it('treats 403 and 404 as no access, and other statuses as not', () => {
    expect(isAccessDenied(new ApiError(403, 'forbidden', 'x'))).toBe(true);
    expect(isAccessDenied(new ApiError(404, 'workspace_not_found', 'x'))).toBe(true);
    expect(isAccessDenied(new ApiError(500, 'internal_error', 'x'))).toBe(false);
    expect(isAccessDenied(new Error('x'))).toBe(false);
  });

  it('maps server field messages onto known fields only', () => {
    const error = new ApiError(422, 'validation_failed', 'x', {
      fields: { companyEmail: 'Enter a valid email.', currency: 'ignored', name: 42 },
    });
    expect(toFieldErrors(error)).toEqual({ companyEmail: 'Enter a valid email.' });
    expect(describeSaveFailure(error)).toMatchObject({
      kind: 'error',
      fieldErrors: { companyEmail: 'Enter a valid email.' },
    });
  });

  it('gives one plain message for a denial and for a definite client error', () => {
    expect(describeSaveFailure(new ApiError(403, 'forbidden', 'x'))).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('do not have access'),
    });
    expect(describeSaveFailure(new ApiError(400, 'malformed_request', 'x'))).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('Could not save'),
    });
  });

  it('treats no answer and any server-side failure as an unknown outcome', () => {
    expect(describeSaveFailure(new TypeError('fetch failed'))).toEqual({ kind: 'unknown' });
    expect(describeSaveFailure(new ApiError(500, 'internal_error', 'x'))).toEqual({
      kind: 'unknown',
    });
    expect(describeSaveFailure(new ApiError(503, 'service_unavailable', 'x'))).toEqual({
      kind: 'unknown',
    });
    expect(isUnknownOutcome(new ApiError(422, 'validation_failed', 'x'))).toBe(false);
    expect(isUnknownOutcome(new ApiError(409, 'settings_version_conflict', 'x'))).toBe(false);
  });
});

describe('editing proof', () => {
  const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
  const capability: WorkspaceWriteCapabilities = {
    workspaceId: WORKSPACE,
    memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
    currency: 'INR',
    permissions: ['workspace.settings'],
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  };

  it('offers editing on web, and on a device only once its connectivity is proven', () => {
    expect(isSettingsEditSupported('web')).toBe(true);
    expect(isSettingsEditSupported('ios')).toBe(false);
    expect(isSettingsEditSupported('android')).toBe(false);
    expect(isSettingsEditSupported('ios', true)).toBe(true);
  });

  it('keeps a read only when it names this workspace and the member holds the settings permission', () => {
    expect(toSettingsEditProof(capability, WORKSPACE)).toBe(capability);
    expect(toSettingsEditProof(capability, WORKSPACE.toUpperCase())).toBe(capability);
    expect(toSettingsEditProof(capability, '00000000-0000-4000-8000-000000000002')).toBeNull();
    expect(
      toSettingsEditProof({ ...capability, permissions: ['members.view'] }, WORKSPACE)
    ).toBeNull();
    expect(toSettingsEditProof(null, WORKSPACE)).toBeNull();
    expect(toSettingsEditProof(undefined, WORKSPACE)).toBeNull();
  });

  it('never reads a write gate: a proof with every gate off still counts', () => {
    expect(
      capability.canCreateOrder || capability.canCreateProduct || capability.canAdjustStock
    ).toBe(false);
    expect(toSettingsEditProof(capability, WORKSPACE)).not.toBeNull();
  });
});
