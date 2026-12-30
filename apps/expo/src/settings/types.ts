import type { BusinessSettingsEditableField, UpdateBusinessSettingsInput } from '@repo/contracts';

/** What the form holds: every editable field as the text the seller sees. */
export type BusinessSettingsFormValues = Record<BusinessSettingsEditableField, string>;

/** One message per field that failed validation. */
export type BusinessSettingsFieldErrors = Partial<Record<BusinessSettingsEditableField, string>>;

/** What turning the form into a save request produced. */
export type BusinessSettingsSubmission =
  | { status: 'ready'; request: UpdateBusinessSettingsInput }
  | { status: 'unchanged' }
  | { status: 'invalid'; errors: BusinessSettingsFieldErrors };

/** How a failed save should be shown: a stale-version refusal, an outcome the client cannot know, or field messages plus one banner message. */
export type BusinessSettingsSaveFailure =
  | { kind: 'conflict' }
  | { kind: 'unknown' }
  | { kind: 'error'; fieldErrors: BusinessSettingsFieldErrors; message: string };
