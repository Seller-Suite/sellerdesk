import type { AuthErrorCode, SocialProvider } from '@repo/contracts';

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
  onSendCode: (email: string) => Promise<AuthActionResult>;
  onSubmitCode: (input: { email: string; code: string }) => Promise<AuthActionResult>;
  onSignedIn: () => void;
  onPasteFromClipboard?: PasteFromClipboard;
};

export type VerifyEmailScreenProps = {
  email: string;
  heading?: string;
  submitLabel?: string;
  onVerify: (code: string) => Promise<AuthActionResult>;
  onResend: () => Promise<AuthActionResult>;
  onBack: () => void;
  /** Opens sign-in from the lockout view; when omitted the lockout's sign-in link uses onBack. */
  onSignIn?: () => void;
  onVerified: () => void;
  onPasteFromClipboard?: PasteFromClipboard;
  /** Sends the code requested when the screen opens after sign-in found the account unverified; omitted when the sign-up step already sent one. */
  sendArrivalCode?: () => Promise<AuthActionResult>;
  /** Label for the back link and the lockout's top link, chosen by the route for the screen that opened verification; defaults to the sign-up label. */
  backLabel?: string;
};
