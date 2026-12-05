import { AUTH_BASE_PATH, PATHS } from './constants';
import {
  handleEmailSignIn,
  handleEmailChangeRequest,
  handleEmailChangeConfirmation,
  handlePasswordChange,
  handleProfileUpdate,
  handleRecoveryCodeCheck,
  handleRecoveryCodeRequest,
  handleRecoveryPasswordReset,
  handleSignup,
  handleSocialAuth,
  handleUsernameSignIn,
  handleVerificationCodeCheck,
  handleVerificationCodeResend,
} from './requests/handlers';
import type { AuthRequestHandler } from './requests/types';
import type { AuthHandler, AuthRequestOptions } from './types';
import { isDisabledAuthPath } from './utils';

/** Refuses disabled endpoints, dispatches known auth POSTs to their request handlers, and passes everything else to Better Auth. */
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
    [PATHS.SEND_VERIFICATION_CODE, handleVerificationCodeResend],
    [PATHS.VERIFY_EMAIL_CODE, handleVerificationCodeCheck],
    [PATHS.REQUEST_RECOVERY_CODE, handleRecoveryCodeRequest],
    [PATHS.CHECK_RECOVERY_CODE, handleRecoveryCodeCheck],
    [PATHS.RESET_PASSWORD_WITH_CODE, handleRecoveryPasswordReset],
    [PATHS.CHANGE_PASSWORD, handlePasswordChange],
    [PATHS.UPDATE_USER, handleProfileUpdate],
    [PATHS.REQUEST_EMAIL_CHANGE, handleEmailChangeRequest],
    [PATHS.CONFIRM_EMAIL_CHANGE, handleEmailChangeConfirmation],
  ]);

  // Pass unmatched requests through so Better Auth can handle them.
  return async (request) => {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (!path.startsWith(`${AUTH_BASE_PATH}/`)) {
      return betterAuthHandler(request);
    }

    // Disabled endpoints are refused here, for every method, so Better Auth never answers them.
    const endpointPath = path.slice(AUTH_BASE_PATH.length);
    if (isDisabledAuthPath(endpointPath)) {
      return new Response('Not Found', { status: 404 });
    }

    const handleRequest = request.method === 'POST' ? handlers.get(endpointPath) : undefined;
    return handleRequest
      ? handleRequest(request, betterAuthHandler, options)
      : betterAuthHandler(request);
  };
}
