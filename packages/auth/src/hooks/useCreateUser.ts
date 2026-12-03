import type { CreateUserInput } from '@repo/contracts';
import { useCallback } from 'react';

type SignupInput = CreateUserInput & { password: string };
type Signup = (input: SignupInput) => Promise<{ error?: { message?: string } | null }>;

export function useCreateUser(signUp: Signup) {
  return useCallback(
    async ({ name, email, password }: SignupInput) => {
      const { error } = await signUp({ name, email, password });
      return error ? (error.message ?? 'Could not create your account.') : undefined;
    },
    [signUp]
  );
}
