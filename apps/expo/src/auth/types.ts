import type { AuthActionResult } from '@repo/auth';
import type { SocialProvider } from '@repo/contracts';

/** Result of a Better Auth request. */
export type AuthRequestOutcome = { error?: unknown };

/** Auth client methods used by the sign-in flow. */
export type AuthActionClient = {
  signIn: {
    social(input: {
      provider: SocialProvider;
      callbackURL: string;
      errorCallbackURL: string;
    }): Promise<AuthRequestOutcome>;
  };
  emailOtp: {
    sendSignInCode(body: { email: string }): Promise<AuthRequestOutcome>;
    signIn(body: { email: string; code: string }): Promise<AuthRequestOutcome>;
  };
};

/** Callback URLs the social sign-in redirects to after success or failure. */
export type SocialCallbackUrls = { callbackURL: string; errorCallbackURL: string };

/** Sign-in actions that resolve to a UI-ready result. */
export type AuthActions = {
  signInWithSocial(provider: SocialProvider): Promise<AuthActionResult>;
  sendSignInCode(email: string): Promise<AuthActionResult>;
  submitSignInCode(input: { email: string; code: string }): Promise<AuthActionResult>;
};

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
