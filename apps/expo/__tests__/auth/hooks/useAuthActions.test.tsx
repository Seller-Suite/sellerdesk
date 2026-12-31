import { renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { authClient } from '@/lib/authClient';

jest.mock('@/lib/authClient', () => ({
  authClient: {
    signIn: {
      social: jest.fn(async () => ({ error: null })),
    },
    emailOtp: {
      sendSignInCode: jest.fn(async () => ({ error: null })),
    },
  },
}));

const fixture = createRootSessionProofFixture(() => ({
  data: null,
  isPending: false,
  isRefetching: false,
  error: null,
}));

describe('useAuthActions', () => {
  // Undoes the platform and window overrides made by the web test, so other tests see the default environment.
  let restoreEnvironment: (() => void)[] = [];
  afterEach(() => {
    restoreEnvironment.forEach((restore) => restore());
    restoreEnvironment = [];
  });

  it('binds the actions to the app auth client', async () => {
    const { result } = await renderHook(() => useAuthActions(), { wrapper: fixture.Wrapper });

    await result.current.sendSignInCode('asha@example.com');

    expect(authClient.emailOtp.sendSignInCode).toHaveBeenCalledWith({
      email: 'asha@example.com',
    });
  });

  it('returns the same actions across re-renders', async () => {
    const { result, rerender } = await renderHook(() => useAuthActions(), {
      wrapper: fixture.Wrapper,
    });
    const first = result.current;

    await rerender({});

    expect(result.current).toBe(first);
  });

  it('starts native social sign-in with relative callbacks', async () => {
    const { result } = await renderHook(() => useAuthActions(), { wrapper: fixture.Wrapper });

    await result.current.signInWithSocial('google');

    expect(authClient.signIn.social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: '/inbox',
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
    const { result } = await renderHook(() => useAuthActions(), { wrapper: fixture.Wrapper });

    await result.current.signInWithSocial('facebook');

    expect(authClient.signIn.social).toHaveBeenCalledWith({
      provider: 'facebook',
      callbackURL: 'https://app.example.test/inbox',
      errorCallbackURL: 'https://app.example.test/sign-in',
    });
  });
});
