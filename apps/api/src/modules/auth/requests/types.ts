import type { AuthHandler, AuthRequestOptions } from '../types';

export type AuthRequestHandler = (
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) => Promise<Response>;
