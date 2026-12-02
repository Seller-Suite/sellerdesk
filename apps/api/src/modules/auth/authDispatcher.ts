import { AUTH_BASE_PATH, PATHS } from './constants';
import {
  handleEmailSignIn,
  handlePasswordChange,
  handlePasswordReset,
  handlePasswordResetRequest,
  handleProfileUpdate,
  handleSignup,
  handleSocialAuth,
  handleUsernameSignIn,
  handleVerificationEmail,
} from './requests/handlers';
import type { AuthRequestHandler } from './requests/types';
import type { AuthHandler, AuthRequestOptions } from './types';

/** Dispatches known auth POSTs to their request handlers before calling Better Auth. */
export function createAuthDispatcher(
  betterAuthHandler: AuthHandler,
  options: AuthRequestOptions
): AuthHandler {
  const handlers = new Map<string, AuthRequestHandler>([
    [PATHS.SIGN_UP, handleSignup],
    [PATHS.SIGN_IN_EMAIL, handleEmailSignIn],
    [PATHS.SIGN_IN_USERNAME, handleUsernameSignIn],
    [PATHS.SIGN_IN_SOCIAL, handleSocialAuth],
    [PATHS.LINK_SOCIAL, handleSocialAuth],
    [PATHS.SEND_VERIFICATION, handleVerificationEmail],
    [PATHS.REQUEST_PASSWORD_RESET, handlePasswordResetRequest],
    [PATHS.RESET_PASSWORD, handlePasswordReset],
    [PATHS.CHANGE_PASSWORD, handlePasswordChange],
    [PATHS.UPDATE_USER, handleProfileUpdate],
  ]);

  // Pass unmatched requests through so Better Auth can handle them.
  return (request) => {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (request.method !== 'POST' || !path.startsWith(`${AUTH_BASE_PATH}/`)) {
      return betterAuthHandler(request);
    }

    const handleRequest = handlers.get(path.slice(AUTH_BASE_PATH.length));
    return handleRequest
      ? handleRequest(request, betterAuthHandler, options)
      : betterAuthHandler(request);
  };
}
