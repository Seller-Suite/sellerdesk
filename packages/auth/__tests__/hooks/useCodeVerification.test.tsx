import { act, renderHook } from '@testing-library/react-native';
import { AUTH_ERROR_CODES, LOCKOUT_SECONDS, RESEND_COOLDOWN_SECONDS } from '@repo/contracts';

import {
  useCodeVerification,
  type CodeVerification,
  type CodeVerificationOptions,
} from '../../src/hooks/useCodeVerification';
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
    expect(view.result.current.lockout).toBeDefined();
    await act(async () => {
      jest.advanceTimersByTime(60_000);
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

  it('sends one verification when submit fires twice before the screen re-renders', async () => {
    const { options, view } = await renderVerification();
    await typeCode(view, SAMPLE_CODE);

    // Both calls use the same render's handler, as an Enter press and a tap landing in one frame would.
    const { submitCode } = view.result.current;
    await act(async () => {
      await Promise.all([submitCode(), submitCode()]);
    });

    expect(options.verifyCode).toHaveBeenCalledTimes(1);
    expect(options.onVerified).toHaveBeenCalledTimes(1);
  });

  it('sends one resend when resend fires twice before the screen re-renders', async () => {
    const { options, view } = await renderVerification();
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });

    const { resendCode } = view.result.current;
    await act(async () => {
      await Promise.all([resendCode(), resendCode()]);
    });

    expect(options.resendCode).toHaveBeenCalledTimes(1);
  });

  it('ignores a resend that arrives while a verification is running', async () => {
    const { options, view } = await renderVerification();
    await typeCode(view, SAMPLE_CODE);
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });

    const { submitCode, resendCode } = view.result.current;
    await act(async () => {
      await Promise.all([submitCode(), resendCode()]);
    });

    expect(options.verifyCode).toHaveBeenCalledTimes(1);
    expect(options.resendCode).not.toHaveBeenCalled();
  });

  it('allows another attempt once a rejected verification finishes', async () => {
    const { options, view } = await renderVerification({
      verifyCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.INVALID_CODE)),
    });
    await typeCode(view, SAMPLE_CODE);

    await submit(view);
    await typeCode(view, SAMPLE_CODE);
    await submit(view);

    expect(options.verifyCode).toHaveBeenCalledTimes(2);
  });
  it('rejects retained verify and edit callbacks after newer digits, even A to B to A', async () => {
    const { options, view } = await renderVerification();
    await typeCode(view, SAMPLE_CODE);
    const old = view.result.current;
    await typeCode(view, '111111');
    await typeCode(view, SAMPLE_CODE);
    await act(async () => {
      old.changeCode('222222');
      await old.submitCode();
    });
    expect(view.result.current.code).toBe(SAMPLE_CODE);
    expect(options.verifyCode).not.toHaveBeenCalled();
    await submit(view);
    expect(options.verifyCode).toHaveBeenCalledTimes(1);
    await submit(view);
    expect(options.verifyCode).toHaveBeenCalledTimes(1);
    expect(options.onVerified).toHaveBeenCalledTimes(1);
  });

  it('does not accept a late verification after its challenge is retired', async () => {
    let live = true;
    let resolveVerify: (value: typeof SUCCESS_RESULT) => void = () => undefined;
    const { options, view } = await renderVerification({
      isCurrent: () => live,
      verifyCode: jest.fn(
        () =>
          new Promise<typeof SUCCESS_RESULT>((resolve) => {
            resolveVerify = resolve;
          })
      ),
    });
    await typeCode(view, SAMPLE_CODE);
    let pending = Promise.resolve();
    await act(async () => {
      pending = view.result.current.submitCode();
    });
    live = false;
    await act(async () => {
      resolveVerify(SUCCESS_RESULT);
      await pending;
    });
    expect(options.onVerified).not.toHaveBeenCalled();
    await act(async () => view.result.current.submitCode());
    expect(options.verifyCode).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer edit rather than a late clipboard answer', async () => {
    let resolveClipboard: (value: string) => void = () => undefined;
    const { view } = await renderVerification({
      readClipboard: () =>
        new Promise<string>((resolve) => {
          resolveClipboard = resolve;
        }),
    });
    let pending = Promise.resolve();
    await act(async () => {
      pending = view.result.current.pasteCode();
    });
    await typeCode(view, '111111');
    await act(async () => {
      resolveClipboard(SAMPLE_CODE);
      await pending;
    });
    expect(view.result.current.code).toBe('111111');
  });

  it('treats a thrown resend as uncertain and enforces a fresh cooldown without automatically resending', async () => {
    const { options, view } = await renderVerification({
      resendCode: jest.fn().mockRejectedValue(new Error('lost')),
    });
    await act(async () => {
      jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
    });
    const old = view.result.current.resendCode;
    await resend(view);
    expect(view.result.current.notice).toBe(
      'Unable to connect. Check your internet connection and try again.'
    );
    expect(view.result.current.countdown.remainingSeconds).toBe(RESEND_COOLDOWN_SECONDS);
    await act(async () => {
      await old();
      await view.result.current.resendCode();
    });
    expect(options.resendCode).toHaveBeenCalledTimes(1);
  });
  it.each(['verify', 'resend'] as const)(
    'does not dispatch %s if the opening retires as pending is published',
    async (kind) => {
      const current = jest.fn(() => true);
      const { options, view } = await renderVerification({ isCurrent: current });
      await typeCode(view, SAMPLE_CODE);
      await act(async () => {
        jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
      });
      current.mockReturnValueOnce(true).mockReturnValue(false);
      await (kind === 'verify' ? submit(view) : resend(view));
      expect(options.verifyCode).not.toHaveBeenCalled();
      expect(options.resendCode).not.toHaveBeenCalled();
      expect(options.onVerified).not.toHaveBeenCalled();
    }
  );

  it('treats a thrown verify as uncertain instead of accepting the code or retrying automatically', async () => {
    const { options, view } = await renderVerification({
      verifyCode: jest.fn().mockRejectedValue(new Error('TEST-ONLY lost verify')),
    });
    await typeCode(view, SAMPLE_CODE);
    await submit(view);
    expect(view.result.current.notice).toBe(
      'Unable to connect. Check your internet connection and try again.'
    );
    expect(view.result.current.isVerifying).toBe(false);
    expect(options.onVerified).not.toHaveBeenCalled();
    expect(options.verifyCode).toHaveBeenCalledTimes(1);
  });

  it('never retargets an old verify handler to a replaced action in the same challenge', async () => {
    const former = jest.fn(async () => SUCCESS_RESULT);
    const current = jest.fn(async () => SUCCESS_RESULT);
    const onVerified = jest.fn();
    const resendCode = jest.fn(async () => SUCCESS_RESULT);
    const view = await renderHook(
      ({ verifyCode }: { verifyCode: CodeVerificationOptions['verifyCode'] }) =>
        useCodeVerification({ verifyCode, resendCode, onVerified }),
      { initialProps: { verifyCode: former } }
    );
    await typeCode(view, SAMPLE_CODE);
    const old = view.result.current.submitCode;
    await view.rerender({ verifyCode: current });
    await act(async () => old());
    expect(former).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    await submit(view);
    expect(current).toHaveBeenCalledWith(SAMPLE_CODE);
    expect(onVerified).toHaveBeenCalledTimes(1);
  });
});
