import { ApiError } from '@repo/api-client';
import {
  API_ERROR_CODES,
  BUSINESS_SETTINGS_EDITABLE_FIELDS,
  updateBusinessSettingsInputSchema,
  type BusinessSettings,
  type BusinessSettingsEditableField,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import {
  BUSINESS_SETTINGS_NATIVE_EDIT_PROVEN,
  BUSINESS_SETTINGS_PERMISSION,
  BUSINESS_SETTINGS_STRINGS as STRINGS,
} from './constants';
import type {
  BusinessSettingsFieldErrors,
  BusinessSettingsFormValues,
  BusinessSettingsSaveFailure,
  BusinessSettingsSubmission,
} from './types';

/** Turns the stored settings into the text the form starts with; a missing optional value is an empty field. */
export function settingsToFormValues(settings: BusinessSettings): BusinessSettingsFormValues {
  return {
    name: settings.name,
    timezone: settings.timezone,
    category: settings.category,
    description: settings.description ?? '',
    websiteUrl: settings.websiteUrl ?? '',
    taxId: settings.taxId ?? '',
    companyEmail: settings.companyEmail ?? '',
  };
}

/** Lists the fields whose trimmed text differs from the stored value. */
export function findChangedFields(
  settings: BusinessSettings,
  values: BusinessSettingsFormValues
): BusinessSettingsEditableField[] {
  const stored = settingsToFormValues(settings);
  return BUSINESS_SETTINGS_EDITABLE_FIELDS.filter(
    (field) => values[field].trim() !== stored[field].trim()
  );
}

/** Reports whether the seller has edited anything; whitespace-only differences do not count. */
export function isFormDirty(settings: BusinessSettings, values: BusinessSettingsFormValues) {
  return findChangedFields(settings, values).length > 0;
}

/**
 * Builds the save request from the form: only changed fields are sent, with the version the form
 * was loaded at. The shared contract schema validates it, so the form and the API agree.
 */
export function buildSubmission(
  settings: BusinessSettings,
  values: BusinessSettingsFormValues
): BusinessSettingsSubmission {
  const changed = findChangedFields(settings, values);
  if (changed.length === 0) return { status: 'unchanged' };

  const candidate: Record<string, string> = { expectedVersion: settings.version };
  for (const field of changed) candidate[field] = values[field];

  const parsed = updateBusinessSettingsInputSchema.safeParse(candidate);
  if (!parsed.success) {
    const errors: BusinessSettingsFieldErrors = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (BUSINESS_SETTINGS_EDITABLE_FIELDS.some((name) => name === field)) {
        errors[field as BusinessSettingsEditableField] ??= issue.message;
      }
    }
    return { status: 'invalid', errors };
  }
  return { status: 'ready', request: parsed.data };
}

/** Maps field messages from a 422 response onto the form's fields; unknown keys are dropped. */
export function toFieldErrors(error: ApiError): BusinessSettingsFieldErrors {
  const errors: BusinessSettingsFieldErrors = {};
  for (const field of BUSINESS_SETTINGS_EDITABLE_FIELDS) {
    const message = error.fields?.[field];
    if (typeof message === 'string') errors[field] = message;
  }
  return errors;
}

/** Reports whether a failure is the stale-version refusal. */
export function isVersionConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === API_ERROR_CODES.SETTINGS_VERSION_CONFLICT;
}

/** Reports whether a failure means the caller may not use these settings (no permission or no such workspace). */
export function isAccessDenied(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/** Reports whether a failed save may still have been applied: no answer at all, or a server-side failure that could have come after the write. */
export function isUnknownOutcome(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500;
}

/** Decides how to show a failed save: a conflict or an unknown outcome asks for a reload, a 422 marks its fields, anything else gets one plain message. The draft is never touched. */
export function describeSaveFailure(error: unknown): BusinessSettingsSaveFailure {
  if (isVersionConflict(error)) return { kind: 'conflict' };
  // A save that may have been applied is never offered as a plain retry; the seller reconciles against the server.
  if (isUnknownOutcome(error)) return { kind: 'unknown' };
  if (error instanceof ApiError) {
    const fieldErrors = toFieldErrors(error);
    if (Object.keys(fieldErrors).length > 0) {
      return { kind: 'error', fieldErrors, message: STRINGS.checkFields };
    }
    return {
      kind: 'error',
      fieldErrors: {},
      message: isAccessDenied(error) ? STRINGS.denied : STRINGS.saveFailed,
    };
  }
  return { kind: 'unknown' };
}

/** Reports whether editing may be offered on this platform: always on web, and on a device only once its connectivity is proven. */
export function isSettingsEditSupported(
  platform: string,
  nativeProven: boolean = BUSINESS_SETTINGS_NATIVE_EDIT_PROVEN
): boolean {
  return platform === 'web' || nativeProven;
}

/** Keeps a capability read only when it names this workspace and the member holds the settings permission; anything else is no proof. */
export function toSettingsEditProof(
  capability: WorkspaceWriteCapabilities | null | undefined,
  workspaceId: string
): WorkspaceWriteCapabilities | null {
  if (!capability) return null;
  const sameWorkspace = capability.workspaceId.toLowerCase() === workspaceId.toLowerCase();
  return sameWorkspace && capability.permissions.includes(BUSINESS_SETTINGS_PERMISSION)
    ? capability
    : null;
}
