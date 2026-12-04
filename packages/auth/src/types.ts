import type { AuthErrorCode, SocialProvider } from '@repo/contracts';

/** Error returned by an injected auth action; NETWORK_ERROR means the request never reached the API. */
export type AuthActionError = {
  code: AuthErrorCode | 'NETWORK_ERROR';
  message: string;
  retryAfterSeconds?: number;
};

/** Outcome every injected auth action resolves with, so screens never see thrown errors. */
export type AuthActionResult = { ok: true } | { ok: false; error: AuthActionError };

/** Reads text from the device clipboard; supplied by the app on native, where pasting a code is offered. */
export type PasteFromClipboard = () => Promise<string | undefined>;

/** Social sign-in props shared by the sign-in and sign-up screens. Every supported provider button always renders; `providers` lists the configured ones, and pressing a button for an unlisted provider shows an unavailable message without calling onSocialSignIn. */
export type SocialSignInProps = {
  providers: readonly SocialProvider[];
  onSocialSignIn: (provider: SocialProvider) => Promise<AuthActionResult>;
};

export type SignInScreenProps = SocialSignInProps & {
  onSignIn: (input: { identifier: string; password: string }) => Promise<AuthActionResult>;
  onCreateAccount: () => void;
  onForgotPassword: () => void;
  /** Called with the email when sign-in answers EMAIL_NOT_VERIFIED; the app routes to verify email. */
  onVerificationRequired: (email: string) => void;
  onSignedIn: () => void;
};

export type SignUpScreenProps = SocialSignInProps & {
  onSignUp: (input: { email: string; password: string }) => Promise<AuthActionResult>;
  onSignIn: () => void;
  onForgotPassword: () => void;
  /** Called with the email once the account exists and a verification code was sent. */
  onVerificationRequired: (email: string) => void;
};

export type VerifyEmailScreenProps = {
  email: string;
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

export type AccountReadyScreenProps = { onContinue: () => void };

export type ForgotPasswordScreenProps = {
  initialEmail?: string;
  onRequestCode: (email: string) => Promise<AuthActionResult>;
  onBack: () => void;
  onCodeSent: (email: string) => void;
};

export type VerifyRecoveryCodeScreenProps = {
  email: string;
  onVerifyCode: (code: string) => Promise<AuthActionResult>;
  onResend: () => Promise<AuthActionResult>;
  onBack: () => void;
  /** Opens sign-in from the lockout view's bottom link; when omitted that link uses onBack. */
  onSignIn?: () => void;
  onVerified: (code: string) => void;
  onPasteFromClipboard?: PasteFromClipboard;
};

export type ResetPasswordScreenProps = {
  email: string;
  code: string;
  onReset: (input: { newPassword: string; confirmPassword: string }) => Promise<AuthActionResult>;
  onBack: () => void;
  onPasswordUpdated: () => void;
};

export type PasswordUpdatedScreenProps = { onBackToSignIn: () => void };
