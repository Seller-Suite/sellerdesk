import type { AuthErrorCode, SocialProvider } from '@repo/contracts';
import type { Control } from 'react-hook-form';

/** Error returned by an injected auth action; the network_error code means the request never reached the API. */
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
  onSelectProvider: (provider: SocialProvider) => void;
  onSendCode: () => void;
  pendingProvider?: SocialProvider;
};

export type SignInCodePanelProps = {
  email: string;
  onChangeEmail: () => void;
  onResend: () => Promise<AuthActionResult>;
  onVerify: (code: string) => Promise<AuthActionResult>;
  onSignedIn: () => void;
  onPasteFromClipboard?: PasteFromClipboard;
};
