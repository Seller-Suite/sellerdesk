import type { AuthHandler, AuthRequestOptions } from '../types';

export type AuthRequestHandler = (
  request: Request,
  forward: AuthHandler,
  options: AuthRequestOptions
) => Promise<Response>;
