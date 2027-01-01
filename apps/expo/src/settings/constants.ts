import type { BusinessSettingsEditableField } from '@repo/contracts';

/** Query key prefix of the business settings; user and workspace follow it so tenants never share a cache entry. */
export const BUSINESS_SETTINGS_QUERY_KEY = 'business-settings';

/** Permission the settings need; the same one the API enforces. */
export const BUSINESS_SETTINGS_PERMISSION = 'workspace.settings';

/**
 * Whether editing is proven on a device. Nothing in this app feeds a real connectivity signal on iOS or Android yet,
 * and the query client's default online state is not proof, so the profile stays read-only there. Keep this false
 * until the native connectivity provider is active and its device behaviour and owner approval are recorded; the
 * browser's own events make web provable.
 */
export const BUSINESS_SETTINGS_NATIVE_EDIT_PROVEN = false;

/** How the seller's text inputs are set up, in display order. Required fields cannot be cleared. */
export const BUSINESS_SETTINGS_FIELDS: readonly {
  name: BusinessSettingsEditableField;
  label: string;
  required: boolean;
  hint?: string;
  multiline?: boolean;
  keyboardType?: 'default' | 'email-address' | 'url';
  autoCapitalize?: 'none' | 'sentences' | 'words';
  autoComplete?: 'email' | 'off' | 'organization' | 'url';
}[] = [
  {
    name: 'name',
    label: 'Business name',
    required: true,
    autoCapitalize: 'words',
    autoComplete: 'organization',
  },
  { name: 'category', label: 'Business category', required: true, autoCapitalize: 'sentences' },
  {
    name: 'timezone',
    label: 'Timezone',
    required: true,
    hint: 'A timezone name such as Asia/Kolkata.',
    autoCapitalize: 'none',
    autoComplete: 'off',
  },
  { name: 'description', label: 'Description', required: false, multiline: true },
  {
    name: 'websiteUrl',
    label: 'Website',
    required: false,
    hint: 'Start with http:// or https://.',
    keyboardType: 'url',
    autoCapitalize: 'none',
    autoComplete: 'url',
  },
  {
    name: 'taxId',
    label: 'Tax ID',
    required: false,
    hint: 'Saved as you type it. SellerDesk does not check it or apply GST rules.',
    autoCapitalize: 'none',
    autoComplete: 'off',
  },
  {
    name: 'companyEmail',
    label: 'Company email',
    required: false,
    keyboardType: 'email-address',
    autoCapitalize: 'none',
    autoComplete: 'email',
  },
];

export const BUSINESS_SETTINGS_STRINGS = {
  title: 'Business settings',
  loading: 'Loading business settings…',
  loadFailed: 'Could not load the business settings.',
  retry: 'Try again',
  denied: 'You do not have access to the business settings in this workspace.',
  notFound: 'This workspace could not be found.',
  save: 'Save changes',
  saving: 'Saving…',
  discard: 'Discard changes',
  saved: 'Business settings saved.',
  nothingToSave: 'Nothing to save.',
  saveFailed: 'Could not save. Your changes are still here, so you can try again.',
  networkFailed: 'Could not reach SellerDesk. Your changes are still here, so you can try again.',
  checkFields: 'Check the highlighted fields.',
  conflictTitle: 'These settings changed somewhere else.',
  conflictBody:
    'Load the latest settings to review them. Loading replaces what you typed, so copy anything you want to keep first.',
  unknownTitle: 'We could not confirm that the save went through.',
  unknownBody:
    'Saving is paused so nothing is saved twice. Load the latest settings to see what was saved. Loading replaces what you typed, so copy anything you want to keep first.',
  conflictAction: 'Load latest settings',
  discardTitle: 'Discard your changes?',
  discardBody: 'The fields go back to the saved settings.',
  discardKeep: 'Keep editing',
  discardConfirm: 'Discard',
  unsavedWarning: 'You have unsaved changes.',
  lockedTitle: 'Set when the business was created',
  lockedBody: 'Country and currency cannot be changed here.',
  country: 'Country',
  currency: 'Currency',
  readinessTitle: 'Profile status',
  currencyUnsupported:
    'Orders cannot be created in this currency yet, so order creation stays unavailable for this business.',
  taxIdMissing:
    'No tax ID is saved. It is optional, and SellerDesk does not apply or check GST rules.',
  taxIdSaved: 'A tax ID is saved. SellerDesk does not check it or apply GST rules.',
  emailMissing: 'No company email is saved.',
  emailSaved: 'A company email is saved.',
  editUnavailableDevice:
    'Editing the business profile is not available on this device yet. You can review the saved settings here.',
  accessChecking: 'Checking that you can edit these settings…',
  accessUnconfirmed:
    'We could not confirm that you can edit these settings right now. Your changes are still here, and nothing was sent.',
  accessRecheck: 'Check again',
  notSentAccess:
    'Nothing was sent because your access to these settings could not be confirmed. Your changes are still here, so you can try again.',
  reloadNotConfirmed:
    'The latest settings were not loaded because your access could not be confirmed. Try again in a moment.',
} as const;
