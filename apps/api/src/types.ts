import type { createApp } from './app';
import type { createAuthHandler } from './modules/auth/authHandler';

export type AppDependencies = {
  corsOrigins: string[];
  authHandler: ReturnType<typeof createAuthHandler>;
};

export type AppType = ReturnType<typeof createApp>;

export type BunRequestServer = {
  requestIP(request: Request): { address: string } | null;
};
