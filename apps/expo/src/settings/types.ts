import type {
  BusinessSettingsEditableField,
  UpdateBusinessSettingsInput,
  WorkspaceWriteCapabilities,
} from '@repo/contracts';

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

/**
 * Whether this view may save. `unsupported`: the device has no proof of connectivity. `idle`: nothing was edited, so
 * no proof was asked for. `checking`: a fresh read is under way. `ready`: a current server proof names this member
 * with the settings permission. `unconfirmed`: no proof could be had (offline, refused for now, or retired).
 */
export type SettingsEditState = 'unsupported' | 'idle' | 'checking' | 'ready' | 'unconfirmed';

/** The authoritative proof a save needs, taken from the workspace capability read; it never grants a write on its own. */
export type SettingsEditAccess = {
  state: SettingsEditState;
  /** The settled proof of this render, or null. */
  capability: WorkspaceWriteCapabilities | null;
  /** Reads a fresh proof; null unless it names this workspace with the settings permission and is current. */
  refresh: () => Promise<WorkspaceWriteCapabilities | null>;
  /** Rechecks, synchronously, that this exact proof is still the current settled one. */
  isCurrent: (proof: WorkspaceWriteCapabilities | null) => boolean;
};
