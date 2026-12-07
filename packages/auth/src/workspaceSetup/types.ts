import type { ReactNode } from 'react';
import type { CreateWorkspaceRequest } from '@repo/contracts';

/** One choice in a select: the stored value, the text shown for it and an optional leading glyph such as a flag. */
export type SelectOption = {
  value: string;
  label: string;
  leading?: string;
};

/** Fields of the setup form that the server can reject with a message. */
export type WorkspaceSetupField =
  | 'name'
  | 'category'
  | 'country'
  | 'currency'
  | 'description'
  | 'websiteUrl'
  | 'taxId'
  | 'companyEmail';

/** The form values; the optional details stay as typed text and the server treats blank as not provided. */
export type WorkspaceSetupValues = Record<WorkspaceSetupField, string>;

/** What the app sends to create the workspace; the app adds the device timezone itself. */
export type WorkspaceSetupInput = Omit<CreateWorkspaceRequest, 'timezone'>;

/** A failed create: a banner message, an optional per-field message, and whether the request never reached the API. */
export type WorkspaceSetupError = {
  message: string;
  fields?: Partial<Record<WorkspaceSetupField, string>>;
  isNetworkError?: boolean;
};

/** Outcome the injected create action resolves with, so the screen never sees thrown errors. */
export type WorkspaceSetupResult = { ok: true } | { ok: false; error: WorkspaceSetupError };

export type WorkspaceSetupScreenProps = {
  /** Country the form starts on, as a two-letter code taken from the device; unknown or missing codes fall back to India. */
  initialCountry?: string;
  onCreateWorkspace: (input: WorkspaceSetupInput) => Promise<WorkspaceSetupResult>;
  /** Called once the workspace exists, when the app needs to act beyond its own route guard. */
  onCreated?: () => void;
  submitLabel?: string;
  progress?: ReactNode;
  /** Replaces the light/dark toggle at the right of the header, such as a theme button with an account button. */
  headerActions?: ReactNode;
};

/** The selects on the setup form; only one list is open at a time. */
export type SelectName = 'category' | 'country' | 'currency';
