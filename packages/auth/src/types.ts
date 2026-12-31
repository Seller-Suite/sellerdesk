import type { AuthErrorCode, SocialProvider } from '@repo/contracts';
import type { Control } from 'react-hook-form';

/** Error returned by an injected auth action; a network_error does not establish whether the server received the request. */
export type AuthActionError = {
  code: AuthErrorCode;
  message: string;
  retryAfterSeconds?: number;
};

/** Outcome every injected auth action resolves with, so screens never see thrown errors. */
export type AuthActionResult = { ok: true } | { ok: false; error: AuthActionError };

/** Reads text from the device clipboard; supplied by the app on native, where pasting a code is offered. */
export type PasteFromClipboard = () => Promise<string | undefined>;

/** Social sign-in props used by the sign-in screen. Every supported provider button always renders; `providers` lists the configured ones, and pressing a button for an unlisted provider shows an unavailable message without calling onSocialSignIn. */
export type SocialSignInProps = {
  providers: readonly SocialProvider[];
  onSocialSignIn: (provider: SocialProvider) => Promise<AuthActionResult>;
};

export type SignInScreenProps = SocialSignInProps & {
  onBack?: () => void;
  onSendCode: (email: string) => Promise<AuthActionResult>;
  onSubmitCode: (input: { email: string; code: string }) => Promise<AuthActionResult>;
  onSignedIn: () => void;
  onPasteFromClipboard?: PasteFromClipboard;
};

/** Form values held by the email step. */
export type SignInEmailFormValues = { email: string };

/** Props for the email step panel; the screen owns the form state and passes it down. */
export type SignInEmailPanelProps = {
  /** Focuses the address field when the panel opens, used after the person returns from the code step. */
  autoFocusEmail?: boolean;
  control: Control<SignInEmailFormValues>;
  bannerMessage?: string;
  isSubmitBlocked: boolean;
  isSubmitting: boolean;
  /** The current email opening accepted an edit; false means a retained or disabled field must not change. */
  onEmailEdit?: () => boolean;
  onSelectProvider: (provider: SocialProvider) => void;
  onSendCode: () => void;
  pendingProvider?: SocialProvider;
};

export type SignInCodePanelProps = {
  email: string;
  /** Live opening proof from the owning sign-in screen; retired callbacks cannot request or navigate. */
  isCurrent?: () => boolean;
  onChangeEmail: () => void;
  onResend: () => Promise<AuthActionResult>;
  onVerify: (code: string) => Promise<AuthActionResult>;
  onSignedIn: () => void;
  onPasteFromClipboard?: PasteFromClipboard;
};

/** The coherent session, account and API client an administrator read belongs to; a change to any field retires it. */
export type AdminReadScope = {
  adminId: string;
  sessionId: string;
  clientRevision: number;
};

/** Props for the administrator user list; a null scope means no authorized proof exists for this session. */
export type AdminUsersScreenProps = {
  scope: AdminReadScope | null;
  /** False while the session is pending, refetching or errored: nothing is read or shown, and earlier pages are dropped. */
  ready: boolean;
  /** Called once when the server refuses the read, so the host can re-prove the session. */
  onAccessLost?: () => void;
};
