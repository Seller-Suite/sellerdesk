import { renderHook } from '@testing-library/react-native';

import { useCreateUser } from '../../src/hooks/useCreateUser';

it('returns the signup error or a fallback and resolves on success', async () => {
  const signup = jest
    .fn<Promise<{ error?: { message?: string } }>, [unknown]>()
    .mockResolvedValueOnce({ error: { message: 'Email taken' } })
    .mockResolvedValueOnce({ error: {} })
    .mockResolvedValueOnce({});
  const { result } = await renderHook(() => useCreateUser(signup));
  const user = { name: 'Asha', email: 'asha@example.com', password: 'Examplepass1!' };

  await expect(result.current(user)).resolves.toBe('Email taken');
  await expect(result.current(user)).resolves.toBe('Could not create your account.');
  await expect(result.current(user)).resolves.toBeUndefined();
  expect(signup).toHaveBeenCalledWith({ ...user, displayName: user.name });
});
