import type { UserDto } from '@repo/contracts';

export type AdminUsersDependencies = {
  getSessionUser: (headers: Headers) => Promise<{ role: string } | null>;
  listUsers: (pagination: { limit: number; offset: number }) => Promise<UserDto[]>;
};
