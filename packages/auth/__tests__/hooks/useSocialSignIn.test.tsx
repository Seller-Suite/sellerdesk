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
  it('allows only one provider request in a frame and rejects a retained callback after it settles', async () => {
    const onSocialSignIn = jest.fn(async () => SUCCESS_RESULT);
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));
    const old = result.current.signInWith;
    await act(async () => {
      await Promise.all([old('google'), old('facebook')]);
    });
    await act(async () => old('facebook'));
    expect(onSocialSignIn).toHaveBeenCalledTimes(1);
    await act(async () => result.current.signInWith('facebook'));
    expect(onSocialSignIn).toHaveBeenCalledTimes(2);
  });

  it('settles a thrown transport failure without an automatic second request', async () => {
    const onSocialSignIn = jest.fn().mockRejectedValue(new Error('lost'));
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));
    await act(async () => result.current.signInWith('google'));
    expect(result.current.pendingProvider).toBeUndefined();
    expect(result.current.error).toBe(
      'Unable to connect. Check your internet connection and try again.'
    );
    expect(onSocialSignIn).toHaveBeenCalledTimes(1);
  });
  it('refuses a provider when its owning phase retires before dispatch', async () => {
    const onSocialSignIn = jest.fn(async () => SUCCESS_RESULT);
    const { result } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, onSocialSignIn));
    const current = jest.fn().mockReturnValueOnce(true).mockReturnValue(false);
    await act(async () => result.current.signInWith('google', current));
    expect(onSocialSignIn).not.toHaveBeenCalled();
    expect(result.current.pendingProvider).toBeUndefined();
    await act(async () => result.current.signInWith('facebook'));
    expect(onSocialSignIn).toHaveBeenCalledWith('facebook');
  });

  it('does not retarget a retained callback to a replacement provider action', async () => {
    const former = jest.fn(async () => SUCCESS_RESULT);
    const current = jest.fn(async () => SUCCESS_RESULT);
    const { result, rerender } = await renderHook(
      ({ action }: { action: typeof former }) => useSocialSignIn(BOTH_PROVIDERS, action),
      { initialProps: { action: former } }
    );
    const old = result.current.signInWith;
    await rerender({ action: current });
    await act(async () => old('google'));
    expect(former).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    await act(async () => result.current.signInWith('facebook'));
    expect(current).toHaveBeenCalledWith('facebook');
  });

  it('retires old provider controls across a configuration A-B-A and ignores a late failure from A', async () => {
    let reject!: (error: Error) => void;
    const action = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          })
      )
      .mockResolvedValue(SUCCESS_RESULT);
    const { result, rerender } = await renderHook(
      ({ providers }: { providers: readonly ('google' | 'facebook')[] }) =>
        useSocialSignIn(providers, action),
      { initialProps: { providers: BOTH_PROVIDERS } }
    );
    const old = result.current.signInWith;
    let work: Promise<void> = Promise.resolve();
    await act(async () => {
      work = old('google');
    });
    await rerender({ providers: ['facebook'] });
    await act(async () => {
      reject(new Error('TEST-ONLY late failure'));
      await work;
    });
    expect(result.current.error).toBeUndefined();
    await rerender({ providers: BOTH_PROVIDERS });
    await act(async () => old('facebook'));
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => result.current.signInWith('facebook'));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('never publishes a late rejected provider request once its owning hook unmounted', async () => {
    let reject!: (error: Error) => void;
    const action = jest.fn(
      () =>
        new Promise<typeof SUCCESS_RESULT>((_resolve, fail) => {
          reject = fail;
        })
    );
    const { result, unmount } = await renderHook(() => useSocialSignIn(BOTH_PROVIDERS, action));
    const retained = result.current.signInWith;
    let work: Promise<void> = Promise.resolve();
    await act(async () => {
      work = retained('google');
    });
    await unmount();
    await act(async () => {
      reject(new Error('TEST-ONLY late failure'));
      await work;
      await retained('facebook');
    });
    expect(action).toHaveBeenCalledTimes(1);
  });
});
