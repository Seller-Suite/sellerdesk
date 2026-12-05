import { act, renderHook } from '@testing-library/react-native';
import { AUTH_ERROR_CODES, LOCKOUT_SECONDS, RESEND_COOLDOWN_SECONDS } from '@repo/contracts';

import { AUTH_NETWORK_ERROR_MESSAGE } from '../../src/constants';
import {
  useCodeVerification,
  type CodeVerification,
  type CodeVerificationOptions,
} from '../../src/hooks/useCodeVerification';
import type { AuthActionResult } from '../../src/types';
import { failureResult, SAMPLE_CODE, SUCCESS_RESULT } from '../utils/authFixtures';

type ResultView = { result: { current: CodeVerification } };

/** Renders the verification hook with mocked actions that succeed unless a test overrides them. */
async function renderVerification(overrides: Partial<CodeVerificationOptions> = {}) {
  const options: CodeVerificationOptions = {
    verifyCode: jest.fn(async () => SUCCESS_RESULT),
    resendCode: jest.fn(async () => SUCCESS_RESULT),
    onVerified: jest.fn(),
    ...overrides,
  };
  const view: ResultView = await renderHook(() => useCodeVerification(options));
  return { options, view };
}

/** Renders the verification hook with an arrival code request that stays pending until the test settles it through settle. */
async function renderWithPendingArrival(overrides: Partial<CodeVerificationOptions> = {}) {
  let settleArrival: (result: AuthActionResult) => void = () => undefined;
  const sendArrivalCode = jest.fn(
    () =>
      new Promise<AuthActionResult>((resolve) => {
        settleArrival = resolve;
      })
  );
  const { options, view } = await renderVerification({ sendArrivalCode, ...overrides });
  // Settles the pending arrival request with the given outcome and waits for the state update.
  const settle = async (result: AuthActionResult) => {
    await act(async () => {
      settleArrival(result);
    });
  };
  return { options, sendArrivalCode, settle, view };
}

/** Types a code into the hook and waits for the state update. */
async function typeCode(view: ResultView, code: string) {
  await act(async () => {
    view.result.current.changeCode(code);
  });
}

/** Runs the submit action and waits for it to finish. */
async function submit(view: ResultView) {
  await act(async () => {
    await view.result.current.submitCode();
  });
}

/** Runs the resend action and waits for it to finish. */
async function resend(view: ResultView) {
  await act(async () => {
    await view.result.current.resendCode();
  });
}

describe('useCodeVerification', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not submit until six digits are entered', async () => {
    const { options, view } = await renderVerification();
    await typeCode(view, '4829');
    expect(view.result.current.canSubmit).toBe(false);

    await submit(view);
    expect(options.verifyCode).not.toHaveBeenCalled();
  });

  it('reports the verified code once the server accepts it', async () => {
    const { options, view } = await renderVerification();
    await typeCode(view, SAMPLE_CODE);
    expect(view.result.current.canSubmit).toBe(true);

    await submit(view);
    expect(options.verifyCode).toHaveBeenCalledWith(SAMPLE_CODE);
    expect(options.onVerified).toHaveBeenCalledWith(SAMPLE_CODE);
    expect(view.result.current.isVerifying).toBe(false);
  });

  it('marks the code as incorrect for INVALID_CODE and clears that state when the code changes', async () => {
    const { view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.INVALID_CODE)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    expect(view.result.current.status).toBe('incorrect');

    await typeCode(view, '482917');
    expect(view.result.current.status).toBe('default');
  });

  it('marks the code as expired for CODE_EXPIRED and keeps that state when the code changes', async () => {
    const { view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.CODE_EXPIRED)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    expect(view.result.current.status).toBe('expired');

    await typeCode(view, '482917');
    expect(view.result.current.status).toBe('expired');
  });

  it('locks the form for the server retry window, or the default lockout when none is given', async () => {
    const { view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 120)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    expect(view.result.current.lockout).toEqual({ key: 1, retryAfterSeconds: 120 });

    const defaultLock = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS)),
    });
    await typeCode(defaultLock.view, SAMPLE_CODE);
    await submit(defaultLock.view);
    expect(defaultLock.view.result.current.lockout?.retryAfterSeconds).toBe(LOCKOUT_SECONDS);
  });

  it('shows other verify failures as a notice', async () => {
    const { view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.NETWORK_ERROR)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    expect(view.result.current.notice).toBe(
      'Unable to connect. Check your internet connection and try again.'
    );
  });

  it('starts a resend cooldown and ignores resend requests while it runs', async () => {
    const { options, view } = await renderVerification();
    expect(view.result.current.countdown.isRunning).toBe(true);

    await resend(view);
    expect(options.resendCode).not.toHaveBeenCalled();
  });

  it('clears the digits, resets the status and restarts the cooldown after a successful resend', async () => {
    const { options, view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.CODE_EXPIRED)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });
    expect(view.result.current.countdown.isRunning).toBe(false);

    await resend(view);
    expect(options.resendCode).toHaveBeenCalledTimes(1);
    expect(view.result.current.code).toBe('');
    expect(view.result.current.status).toBe('default');
    expect(view.result.current.countdown.remainingSeconds).toBe(RESEND_COOLDOWN_SECONDS);
  });

  it('restarts the cooldown from the server window when a resend is too soon', async () => {
    const { view } = await renderVerification({
      resendCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.RESEND_TOO_SOON, 45)),
    });
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });

    await resend(view);
    expect(view.result.current.countdown.remainingSeconds).toBe(45);
    expect(view.result.current.notice).toBe('Please wait before requesting another code.');
  });

  it('falls back to the default cooldown when a too-soon resend gives no window', async () => {
    const { view } = await renderVerification({
      resendCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.RESEND_TOO_SOON)),
    });
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });

    await resend(view);
    expect(view.result.current.countdown.remainingSeconds).toBe(RESEND_COOLDOWN_SECONDS);
  });

  it('locks the form when a resend is throttled and shows other resend failures as a notice', async () => {
    const throttled = await renderVerification({
      resendCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 300)),
    });
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });
    await resend(throttled.view);
    expect(throttled.view.result.current.lockout?.retryAfterSeconds).toBe(300);

    const unavailable = await renderVerification({
      resendCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE)),
    });
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });
    await resend(unavailable.view);
    expect(unavailable.view.result.current.notice).toBe('Account email is unavailable right now.');
  });

  it('clears the lockout and the digits when the lockout ends', async () => {
    const { view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 60)),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);

    await act(async () => {
      view.result.current.endLockout();
    });
    expect(view.result.current.lockout).toBeUndefined();
    expect(view.result.current.code).toBe('');
  });

  it('fills the code from clipboard text and ignores a missing or empty clipboard', async () => {
    const withoutReader = await renderVerification();
    await act(async () => {
      await withoutReader.view.result.current.pasteCode();
    });
    expect(withoutReader.view.result.current.code).toBe('');

    const emptyClipboard = await renderVerification({ readClipboard: async () => undefined });
    await act(async () => {
      await emptyClipboard.view.result.current.pasteCode();
    });
    expect(emptyClipboard.view.result.current.code).toBe('');

    const withText = await renderVerification({ readClipboard: async () => 'Code: 482 916' });
    await act(async () => {
      await withText.view.result.current.pasteCode();
    });
    expect(withText.view.result.current.code).toBe(SAMPLE_CODE);
  });

  it('reports pending verify and resend work while a request is in flight', async () => {
    let resolveVerify: (value: typeof SUCCESS_RESULT) => void = () => undefined;
    const { view } = await renderVerification({
      verifyCode: jest.fn(
        () => new Promise<typeof SUCCESS_RESULT>((resolve) => (resolveVerify = resolve))
      ),
    });
    await typeCode(view, SAMPLE_CODE);

    let pendingSubmit: Promise<void> = Promise.resolve();
    await act(async () => {
      pendingSubmit = view.result.current.submitCode();
    });
    expect(view.result.current.isVerifying).toBe(true);
    expect(view.result.current.canSubmit).toBe(false);

    await act(async () => {
      resolveVerify(SUCCESS_RESULT);
      await pendingSubmit;
    });
    expect(view.result.current.isVerifying).toBe(false);
  });

  it('sends the arrival code once and starts the cooldown only after it succeeds', async () => {
    const { sendArrivalCode, settle, view } = await renderWithPendingArrival();
    expect(view.result.current.countdown.isRunning).toBe(false);
    expect(view.result.current.isResending).toBe(true);

    await settle({ ok: true });

    expect(sendArrivalCode).toHaveBeenCalledTimes(1);
    expect(view.result.current.countdown.isRunning).toBe(true);
    expect(view.result.current.countdown.remainingSeconds).toBe(RESEND_COOLDOWN_SECONDS);
    expect(view.result.current.codeSendFailed).toBe(false);
    expect(view.result.current.isResending).toBe(false);
    expect(view.result.current.notice).toBeUndefined();
  });

  it('shows a failed arrival send as a notice, marks the code as not sent and allows an immediate resend', async () => {
    const { options, settle, view } = await renderWithPendingArrival();

    await settle(failureResult(AUTH_ERROR_CODES.NETWORK_ERROR));
    expect(view.result.current.notice).toBe(AUTH_NETWORK_ERROR_MESSAGE);
    expect(view.result.current.codeSendFailed).toBe(true);
    expect(view.result.current.countdown.isRunning).toBe(false);

    await resend(view);
    expect(options.resendCode).toHaveBeenCalledTimes(1);
    expect(view.result.current.codeSendFailed).toBe(false);
    expect(view.result.current.countdown.isRunning).toBe(true);
  });

  it('restarts the cooldown from the server window when the arrival send is too soon', async () => {
    const { settle, view } = await renderWithPendingArrival();

    await settle(failureResult(AUTH_ERROR_CODES.RESEND_TOO_SOON, 45));

    expect(view.result.current.countdown.remainingSeconds).toBe(45);
    expect(view.result.current.codeSendFailed).toBe(true);
  });

  it('locks the form when the arrival send is throttled', async () => {
    const { settle, view } = await renderWithPendingArrival();

    await settle(failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 300));

    expect(view.result.current.lockout?.retryAfterSeconds).toBe(300);
  });

  it('ignores resend requests while the arrival code request is pending', async () => {
    const { options, view } = await renderWithPendingArrival();

    await resend(view);

    expect(options.resendCode).not.toHaveBeenCalled();
    expect(view.result.current.isResending).toBe(true);
  });
});
