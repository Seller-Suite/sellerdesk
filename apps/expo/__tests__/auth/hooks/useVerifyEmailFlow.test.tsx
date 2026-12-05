import { AUTH_ERROR_CODES } from '@repo/contracts';
import { act, renderHook } from '@testing-library/react-native';
import { useRouter } from 'expo-router';

import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { useVerifyEmailFlow } from '@/auth/hooks/useVerifyEmailFlow';
import type { AuthActions } from '@/auth/types';

jest.mock('expo-router', () => ({ useRouter: jest.fn() }));
jest.mock('@/auth/hooks/useAuthActions', () => ({ useAuthActions: jest.fn() }));

const EMAIL = 'asha@example.com';

// Builds auth actions whose verification calls succeed unless a test overrides them.
function createActions(overrides: Partial<AuthActions> = {}): AuthActions {
  return {
    signInWithIdentifier: jest.fn(async () => ({ ok: true as const })),
    signUpWithEmail: jest.fn(async () => ({ ok: true as const })),
    signInWithSocial: jest.fn(async () => ({ ok: true as const })),
    sendVerificationCode: jest.fn(async () => ({ ok: true as const })),
    verifyEmailCode: jest.fn(async () => ({ ok: true as const })),
    requestRecoveryCode: jest.fn(async () => ({ ok: true as const })),
    checkRecoveryCode: jest.fn(async () => ({ ok: true as const })),
    resetPassword: jest.fn(async () => ({ ok: true as const })),
    ...overrides,
  };
}

describe('useVerifyEmailFlow', () => {
  const setParams = jest.fn();

  beforeEach(() => {
    setParams.mockReset();
    // Only setParams is exercised, so the fake router is narrowed to it for this test.
    jest
      .mocked(useRouter)
      .mockReturnValue({ setParams } as unknown as ReturnType<typeof useRouter>);
  });

  it('passes the email and code to the verification action and returns its result', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    let outcome: Awaited<ReturnType<typeof result.current.verify>> | undefined;
    await act(async () => {
      outcome = await result.current.verify('012345');
    });

    expect(outcome).toEqual({ ok: true });
    expect(actions.verifyEmailCode).toHaveBeenCalledWith({ email: EMAIL, code: '012345' });
  });

  it('returns the rejection when the code is wrong', async () => {
    const error = { code: AUTH_ERROR_CODES.INVALID_CODE, message: 'That code is not correct.' };
    const actions = createActions({
      verifyEmailCode: jest.fn(async () => ({ ok: false as const, error })),
    });
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    let outcome: Awaited<ReturnType<typeof result.current.verify>> | undefined;
    await act(async () => {
      outcome = await result.current.verify('000000');
    });

    expect(outcome).toEqual({ ok: false, error });
  });

  it('clears the arrival flag once so a reload does not ask for another code', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { rerender } = await renderHook(
      ({ requestCode }: { requestCode: boolean }) => useVerifyEmailFlow(EMAIL, requestCode),
      { initialProps: { requestCode: true } }
    );

    await rerender({ requestCode: true });

    expect(setParams).toHaveBeenCalledTimes(1);
    expect(setParams).toHaveBeenCalledWith({ requestCode: '' });
    expect(actions.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('sends the arrival code through the verification action when the screen asks for it', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, true));

    await act(async () => {
      await result.current.sendArrivalCode?.();
    });

    expect(actions.sendVerificationCode).toHaveBeenCalledTimes(1);
    expect(actions.sendVerificationCode).toHaveBeenCalledWith(EMAIL);
  });

  it('offers no arrival send and leaves the flag alone when the flag is not set', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);

    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    expect(result.current.sendArrivalCode).toBeUndefined();
    expect(actions.sendVerificationCode).not.toHaveBeenCalled();
    expect(setParams).not.toHaveBeenCalled();
  });

  it('sends a new code to the address when the user asks for one', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    await act(async () => {
      await result.current.resend();
    });

    expect(actions.sendVerificationCode).toHaveBeenCalledWith(EMAIL);
  });
});
