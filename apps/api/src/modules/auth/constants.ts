export const AUTH_BASE_PATH = '/api/auth';
export const AUTH_BODY_LIMIT = 10 * 1024;

export const PATHS = {
  SIGN_UP: '/sign-up/email',
  SIGN_IN_EMAIL: '/sign-in/email',
  SIGN_IN_USERNAME: '/sign-in/username',
  SIGN_IN_SOCIAL: '/sign-in/social',
  LINK_SOCIAL: '/link-social',
  SEND_VERIFICATION: '/send-verification-email',
  REQUEST_PASSWORD_RESET: '/request-password-reset',
  RESET_PASSWORD: '/reset-password',
  CHANGE_PASSWORD: '/change-password',
  UPDATE_USER: '/update-user',
} as const;

export const VERIFICATION_CALLBACK = '/auth?verified=1';
export const AUTH_CLIENT_IP_HEADER = 'x-sellerdesk-client-ip';
export const AUTH_APP_NAME = 'SellerDesk';
export const DISABLED_AUTH_PATHS = ['/is-username-available'];
export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;
export const MAX_USERNAME_LENGTH = 40;
export const USERNAME_PREFIX_LENGTH = 10;
export const USERNAME_SUFFIX_LENGTH = 24;
export const DEFAULT_USERNAME_PREFIX = 'user';

const RATE_LIMIT_WINDOW_SECONDS = 60;
const PASSWORD_MUTATION_LIMIT = { window: RATE_LIMIT_WINDOW_SECONDS, max: 5 };
const SIGN_IN_LIMIT = { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 };

export const ACCOUNT_LINKING = {
  enabled: true,
  requireLocalEmailVerified: true,
  allowDifferentEmails: false,
};

export const AUTH_RATE_LIMIT = {
  enabled: true,
  storage: 'database',
  window: RATE_LIMIT_WINDOW_SECONDS,
  max: 100,
  customRules: {
    [PATHS.SIGN_UP]: PASSWORD_MUTATION_LIMIT,
    [PATHS.SIGN_IN_EMAIL]: SIGN_IN_LIMIT,
    [PATHS.SIGN_IN_USERNAME]: SIGN_IN_LIMIT,
    [PATHS.SEND_VERIFICATION]: { window: RATE_LIMIT_WINDOW_SECONDS, max: 3 },
    [PATHS.CHANGE_PASSWORD]: PASSWORD_MUTATION_LIMIT,
    [PATHS.REQUEST_PASSWORD_RESET]: PASSWORD_MUTATION_LIMIT,
    [PATHS.RESET_PASSWORD]: PASSWORD_MUTATION_LIMIT,
  },
} as const;
