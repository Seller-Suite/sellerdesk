import type { CreateUserInput } from '@repo/contracts';

export type StoredUser = {
  id: string;
  name: string;
  email: string;
  createdAt: Date;
};

export interface UserRepository {
  create(input: CreateUserInput): Promise<StoredUser | null>;
  list(limit: number): Promise<StoredUser[]>;
}
