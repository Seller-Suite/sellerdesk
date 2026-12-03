import { useCallback } from 'react';

type SignupInput = { name: string; email: string; password: string };
type Signup = (
  input: SignupInput & { displayName: string }
) => Promise<{ error?: { message?: string } | null }>;

// Returns a submit handler that calls sign-up and yields an error message, or undefined on success.
export function useCreateUser(signUp: Signup) {
  return useCallback(
    async ({ name, email, password }: SignupInput) => {
      const { error } = await signUp({ name, displayName: name, email, password });
      return error ? (error.message ?? 'Could not create your account.') : undefined;
    },
    [signUp]
  );
}
