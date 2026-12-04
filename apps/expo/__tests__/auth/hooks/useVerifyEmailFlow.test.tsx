import { act, renderHook } from '@testing-library/react-native';
import { useRouter } from 'expo-router';

import { isAccountReadyHeld, releaseAccountReadyHold } from '@/auth/accountReadyHold';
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

  afterEach(() => {
    releaseAccountReadyHold();
  });

  it('holds the account-ready step while the code is checked, and keeps it on success', async () => {
    let heldDuringCheck = false;
    const actions = createActions({
      verifyEmailCode: jest.fn(async () => {
        heldDuringCheck = isAccountReadyHeld();
        return { ok: true as const };
      }),
    });
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    let outcome: Awaited<ReturnType<typeof result.current.verify>> | undefined;
    await act(async () => {
      outcome = await result.current.verify('012345');
    });

    expect(heldDuringCheck).toBe(true);
    expect(outcome).toEqual({ ok: true });
    expect(isAccountReadyHeld()).toBe(true);
    expect(actions.verifyEmailCode).toHaveBeenCalledWith({ email: EMAIL, code: '012345' });
  });

  it('releases the hold when the code is rejected', async () => {
    const actions = createActions({
      verifyEmailCode: jest.fn(async () => ({
        ok: false as const,
        error: { code: 'INVALID_CODE' as const, message: 'That code is not correct.' },
      })),
    });
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { result } = await renderHook(() => useVerifyEmailFlow(EMAIL, false));

    await act(async () => {
      await result.current.verify('000000');
    });

    expect(isAccountReadyHeld()).toBe(false);
  });

  it('sends one fresh code on arrival and clears the flag so a reload does not resend it', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);
    const { rerender } = await renderHook(
      ({ requestCode }: { requestCode: boolean }) => useVerifyEmailFlow(EMAIL, requestCode),
      { initialProps: { requestCode: true } }
    );

    await rerender({ requestCode: true });

    expect(actions.sendVerificationCode).toHaveBeenCalledTimes(1);
    expect(actions.sendVerificationCode).toHaveBeenCalledWith(EMAIL);
    expect(setParams).toHaveBeenCalledWith({ requestCode: '' });
  });

  it('does not send a code on arrival when the flag is not set', async () => {
    const actions = createActions();
    jest.mocked(useAuthActions).mockReturnValue(actions);

    await renderHook(() => useVerifyEmailFlow(EMAIL, false));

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
