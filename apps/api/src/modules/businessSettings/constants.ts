/** Path segment, under a workspace, of the business settings read and update routes. */
export const BUSINESS_SETTINGS_ROUTE_SEGMENT = 'business-settings';

/** Dedicated permission both routes require; the role matrix lives in @repo/contracts. */
export const BUSINESS_SETTINGS_PERMISSION = 'workspace.settings';

/** Target type written on the audit row of a settings change. */
export const BUSINESS_SETTINGS_AUDIT_TARGET_TYPE = 'workspace';

export const BUSINESS_SETTINGS_MESSAGES = {
  VALIDATION_FAILED: 'Check the highlighted fields.',
  VERSION_CONFLICT:
    'These settings were changed somewhere else. Reload them, review the differences and save again.',
  FORBIDDEN: 'You do not have access to the business settings in this workspace.',
  NOT_FOUND: 'This workspace could not be found.',
} as const;
