export const REQUEST_ID_HEADER = 'X-Request-ID';

export const ERROR_CODES = {
  HTTP_ERROR: 'http_error',
  INTERNAL_ERROR: 'internal_error',
} as const;

export const SAFE_ERROR_CATEGORIES: ReadonlyMap<string, string> = new Map([
  ['42P01', 'database_schema'],
  ['42703', 'database_schema'],
  ['3F000', 'database_schema'],
  ['28P01', 'database_connection'],
  ['08006', 'database_connection'],
  ['CONNECTION_CLOSED', 'database_connection'],
  ['CONNECTION_ENDED', 'database_connection'],
  ['CONNECT_TIMEOUT', 'database_connection'],
  ['ECONNREFUSED', 'upstream_connection'],
  ['ECONNRESET', 'upstream_connection'],
  ['ENOTFOUND', 'upstream_connection'],
  ['ETIMEDOUT', 'upstream_connection'],
  ['23505', 'database_constraint'],
  ['23503', 'database_constraint'],
] as const);

export const RETRY_AFTER_HEADER = 'X-Retry-After';
export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'];
export const CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Idempotency-Key',
  'X-Expected-Member-Id',
  'X-Expected-User-Id',
];
export const CORS_MAX_AGE_SECONDS = 600;
export const MAX_ERROR_CAUSE_DEPTH = 5;

export const PRIVATE_CACHE_CONTROL = 'private, no-store';
export const ROOT_FIELD_KEY = '_';
export const WORKSPACE_ID_PARAM = 'workspaceId';

export const AUTH_MESSAGES = {
  UNAUTHORIZED: 'Sign in to continue.',
  WORKSPACE_NOT_FOUND: 'Workspace not found.',
  FORBIDDEN: 'You do not have permission to do this.',
  MALFORMED_REQUEST: 'Send a valid JSON body.',
} as const;
