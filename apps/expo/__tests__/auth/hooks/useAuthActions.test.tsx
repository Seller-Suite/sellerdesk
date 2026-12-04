import { renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { authClient } from '@/lib/authClient';

jest.mock('@/lib/authClient', () => ({
  authClient: {
    signIn: {
      email: jest.fn(async () => ({ error: null })),
      username: jest.fn(async () => ({ error: null })),
      social: jest.fn(async () => ({ error: null })),
    },
    emailOtp: {
      sendVerificationOtp: jest.fn(async () => ({ error: null })),
      verifyEmail: jest.fn(async () => ({ error: null })),
      requestPasswordReset: jest.fn(async () => ({ error: null })),
      checkVerificationOtp: jest.fn(async () => ({ error: null })),
      resetPassword: jest.fn(async () => ({ error: null })),
    },
    $fetch: jest.fn(async () => ({ error: null })),
  },
}));

describe('useAuthActions', () => {
  // Undoes the platform and window overrides made by the web test, so other tests see the default environment.
  let restoreEnvironment: (() => void)[] = [];
  afterEach(() => {
    restoreEnvironment.forEach((restore) => restore());
    restoreEnvironment = [];
  });

  it('binds the actions to the app auth client', async () => {
    const { result } = await renderHook(() => useAuthActions());

    await result.current.sendVerificationCode('asha@example.com');

    expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({
      email: 'asha@example.com',
    });
  });

  it('returns the same actions across re-renders', async () => {
    const { result, rerender } = await renderHook(() => useAuthActions());
    const first = result.current;

    await rerender({});

    expect(result.current).toBe(first);
  });

  it('starts native social sign-in with relative callbacks', async () => {
    const { result } = await renderHook(() => useAuthActions());

    await result.current.signInWithSocial('google');

    expect(authClient.signIn.social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: '/home',
      errorCallbackURL: '/sign-in',
    });
  });

  it('starts web social sign-in with the browser origin for callbacks', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    restoreEnvironment.push(() => platform.restore());
    Object.defineProperty(globalThis, 'window', {
      value: { location: { origin: 'https://app.example.test' } },
      configurable: true,
    });
    restoreEnvironment.push(() => Reflect.deleteProperty(globalThis, 'window'));
    const { result } = await renderHook(() => useAuthActions());

    await result.current.signInWithSocial('facebook');

    expect(authClient.signIn.social).toHaveBeenCalledWith({
      provider: 'facebook',
      callbackURL: 'https://app.example.test/home',
      errorCallbackURL: 'https://app.example.test/sign-in',
    });
  });
});
