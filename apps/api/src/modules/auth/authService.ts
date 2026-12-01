import type { CreateUserInput, UserDto } from '@repo/contracts';

import { USER_LIST_LIMIT } from './constants';
import type { StoredUser, UserRepository } from './types';

export class DuplicateEmailError extends Error {
  constructor() {
    super('This email is already registered');
    this.name = 'DuplicateEmailError';
  }
}

function toUserDto(user: StoredUser): UserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt.toISOString(),
  };
}

export function createAuthService(repository: UserRepository) {
  return {
    async createUser(input: CreateUserInput): Promise<UserDto> {
      const user = await repository.create(input);

      if (!user) {
        throw new DuplicateEmailError();
      }

      return toUserDto(user);
    },

    async listUsers(): Promise<UserDto[]> {
      const users = await repository.list(USER_LIST_LIMIT);

      return users.map(toUserDto);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
