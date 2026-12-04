import type { AuthActionResult } from '@repo/auth';
import type { ResetPasswordInput, SocialProvider } from '@repo/contracts';

import type { VERIFY_EMAIL_BACK_TARGETS, VERIFY_EMAIL_ORIGINS } from './constants';

/** Screen that opened verify-email, as allowlisted in the from parameter. */
export type VerifyEmailOrigin = (typeof VERIFY_EMAIL_ORIGINS)[keyof typeof VERIFY_EMAIL_ORIGINS];

/** Route and link label that the verify-email Back action uses for one origin. */
export type VerifyEmailBackTarget = (typeof VERIFY_EMAIL_BACK_TARGETS)[VerifyEmailOrigin];

/** Result of one Better Auth request; a null or missing error means success, anything else is an error body. */
export type AuthRequestOutcome = { error?: unknown };

/** Sign-in methods on the Better Auth client that the auth actions use. */
export type AuthSignInClient = {
  email(input: { email: string; password: string }): Promise<AuthRequestOutcome>;
  username(input: { username: string; password: string }): Promise<AuthRequestOutcome>;
  social(input: {
    provider: SocialProvider;
    callbackURL: string;
    errorCallbackURL: string;
  }): Promise<AuthRequestOutcome>;
};

/** SellerDesk email code endpoints from the email OTP client plugin. */
export type AuthEmailOtpClient = {
  sendVerificationOtp(body: { email: string }): Promise<AuthRequestOutcome>;
  verifyEmail(body: { email: string; code: string }): Promise<AuthRequestOutcome>;
  requestPasswordReset(body: { email: string }): Promise<AuthRequestOutcome>;
  checkVerificationOtp(body: { email: string; code: string }): Promise<AuthRequestOutcome>;
  resetPassword(body: ResetPasswordInput): Promise<AuthRequestOutcome>;
};

/** The slice of the Better Auth client the auth actions depend on, so tests can supply fakes. */
export type AuthActionClient = {
  signIn: AuthSignInClient;
  emailOtp: AuthEmailOtpClient;
  $fetch(
    path: string,
    options: { method: 'POST'; body: { email: string; password: string } }
  ): Promise<AuthRequestOutcome>;
};

/** Callback URLs the social sign-in redirects to after success or failure. */
export type SocialCallbackUrls = { callbackURL: string; errorCallbackURL: string };

/** Auth actions that routes call; each resolves to an AuthActionResult, reporting transport failures as NETWORK_ERROR. */
export type AuthActions = {
  signInWithIdentifier(input: { identifier: string; password: string }): Promise<AuthActionResult>;
  signUpWithEmail(input: { email: string; password: string }): Promise<AuthActionResult>;
  signInWithSocial(provider: SocialProvider): Promise<AuthActionResult>;
  sendVerificationCode(email: string): Promise<AuthActionResult>;
  verifyEmailCode(input: { email: string; code: string }): Promise<AuthActionResult>;
  requestRecoveryCode(email: string): Promise<AuthActionResult>;
  checkRecoveryCode(input: { email: string; code: string }): Promise<AuthActionResult>;
  resetPassword(input: ResetPasswordInput): Promise<AuthActionResult>;
};

/** A recovery code that passed its check and waits in memory for the reset step. */
export type PendingRecovery = { email: string; code: string; storedAt: number };

/** Inputs that decide which route groups a session may reach. */
export type RouteAccessInput = {
  hasSession: boolean;
  emailVerified: boolean;
  isAdmin: boolean;
};

/** Route groups a session may reach; the root layout uses these as Stack.Protected guards. */
export type RouteAccess = {
  canUseWorkspace: boolean;
  canUseAdmin: boolean;
  canUseAuth: boolean;
};
