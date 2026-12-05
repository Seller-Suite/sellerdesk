import { act, renderHook } from '@testing-library/react-native';
import { AUTH_ERROR_MESSAGES, AUTH_ERROR_CODES } from '@repo/contracts';

import { useSocialSignIn } from '../../src/hooks/useSocialSignIn';
import { failureResult, SUCCESS_RESULT } from '../utils/authFixtures';

const BOTH_PROVIDERS = ['google', 'facebook'] as const;

describe('useSocialSignIn', () => {
  it('tracks the pending provider while the request runs and clears it afterwards', async () => {
    let resolveRequest: (value: typeof SUCCESS_RESULT) => void = () => undefined;
    const onSocialSignIn = jest.fn(
      () => new Promise<typeof SUCCESS_RESULT>((resolve) => (resolveRequest = resolve))
    );
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));

    let request: Promise<void> = Promise.resolve();
    await act(async () => {
      request = result.current.signInWith('google');
    });
    expect(result.current.pendingProvider).toBe('google');
    expect(onSocialSignIn).toHaveBeenCalledWith('google');

    await act(async () => {
      resolveRequest(SUCCESS_RESULT);
      await request;
    });
    expect(result.current.pendingProvider).toBeUndefined();
    expect(result.current.error).toBeUndefined();
  });

  it('stores the message for a failed provider request', async () => {
    const onSocialSignIn = jest.fn(async () => failureResult(AUTH_ERROR_CODES.NETWORK_ERROR));
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));

    await act(async () => {
      await result.current.signInWith('facebook');
    });
    expect(result.current.error).toBe(
      'Unable to connect. Check your internet connection and try again.'
    );
    expect(result.current.pendingProvider).toBeUndefined();
  });

  it('clears a previous failure when the next attempt starts', async () => {
    const onSocialSignIn = jest
      .fn()
      .mockResolvedValueOnce(failureResult(AUTH_ERROR_CODES.UNKNOWN))
      .mockResolvedValueOnce(SUCCESS_RESULT);
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));

    await act(async () => {
      await result.current.signInWith('google');
    });
    expect(result.current.error).toBe(AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN]);

    await act(async () => {
      await result.current.signInWith('google');
    });
    expect(result.current.error).toBeUndefined();
  });

  it('explains an unconfigured provider without calling the API or marking it pending', async () => {
    const onSocialSignIn = jest.fn(async () => SUCCESS_RESULT);
    const { result } = await renderHook(() => useSocialSignIn(['facebook'], onSocialSignIn));

    await act(async () => {
      await result.current.signInWith('google');
    });
    expect(onSocialSignIn).not.toHaveBeenCalled();
    expect(result.current.pendingProvider).toBeUndefined();
    expect(result.current.error).toBe(
      'Google sign-in isn’t available yet. Use your email instead.'
    );
  });

  it('names the unconfigured provider in its message', async () => {
    const onSocialSignIn = jest.fn(async () => SUCCESS_RESULT);
    const { result } = await renderHook(() => useSocialSignIn([], onSocialSignIn));

    await act(async () => {
      await result.current.signInWith('facebook');
    });
    expect(result.current.error).toBe(
      'Facebook sign-in isn’t available yet. Use your email instead.'
    );
    expect(onSocialSignIn).not.toHaveBeenCalled();
  });
});
