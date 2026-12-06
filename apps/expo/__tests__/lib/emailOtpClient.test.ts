import { SESSION_CONFIRMATION_TIMEOUT_MS } from '../../src/lib/constants';
import { sellerDeskEmailOtpClient } from '../../src/lib/emailOtpClient';

type ActionArgs = Parameters<ReturnType<typeof sellerDeskEmailOtpClient>['getActions']>;

const emailCode = { email: 'asha@example.com', code: '012345' };

describe('SellerDesk email OTP client', () => {
  // Creates the actions with a fake transport, a fake session atom and a record of session notifications.
  function setup() {
    const fetch = jest.fn().mockResolvedValue({ data: { status: true }, error: null });
    const listeners: ((value: object) => void)[] = [];
    const stopListening = jest.fn();
    const sessionAtom = {
      listen: jest.fn((listener: (value: object) => void) => {
        listeners.push(listener);
        return stopListening;
      }),
    };
    // Notifying the session signal starts a refresh, which the tests settle through emitSession.
    const notify = jest.fn();
    const { emailOtp } = sellerDeskEmailOtpClient().getActions(
      fetch as unknown as ActionArgs[0],
      {
        notify,
        listen: jest.fn(),
        atoms: { session: sessionAtom },
      } as unknown as ActionArgs[1]
    );
    // Sends a session state to every listener, as the session atom does while it refreshes.
    const emitSession = (value: object) => listeners.forEach((listener) => listener(value));
    return { fetch, notify, emailOtp, emitSession, stopListening };
  }

  it('sends code requests to the verification and sign-in purposes', async () => {
    const { fetch, emailOtp } = setup();
    const body = { email: emailCode.email };

    await emailOtp.sendVerificationOtp(body);
    await emailOtp.sendSignInCode(body);

    expect(fetch).toHaveBeenNthCalledWith(1, '/email-otp/send-verification-otp', {
      method: 'POST',
      body,
    });
    expect(fetch).toHaveBeenNthCalledWith(2, '/email-otp/send-verification-otp', {
      method: 'POST',
      body: { ...body, type: 'sign-in' },
    });
  });

  it('refreshes the session on successful verification only', async () => {
    const { fetch, notify, emailOtp } = setup();
    fetch.mockResolvedValueOnce({ data: null, error: { code: 'INVALID_OTP' } });

    await emailOtp.verifyEmail(emailCode);
    expect(notify).not.toHaveBeenCalled();

    await emailOtp.verifyEmail(emailCode);
    expect(fetch).toHaveBeenLastCalledWith('/email-otp/verify-email', {
      method: 'POST',
      body: emailCode,
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('$sessionSignal');
  });

  it('does not refresh the session when the code sign-in is rejected', async () => {
    const { fetch, notify, emailOtp } = setup();
    fetch.mockResolvedValueOnce({ data: null, error: { code: 'INVALID_OTP' } });

    const result = await emailOtp.signIn(emailCode);

    expect(result.error).toEqual({ code: 'INVALID_OTP' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports sign-in success only after the refreshed session holds a user', async () => {
    const { fetch, notify, emailOtp, emitSession, stopListening } = setup();

    const pending = emailOtp.signIn(emailCode);
    await Promise.resolve();
    await Promise.resolve();
    expect(fetch).toHaveBeenLastCalledWith('/sign-in/email-otp', {
      method: 'POST',
      body: emailCode,
    });
    expect(notify).toHaveBeenCalledWith('$sessionSignal');

    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    emitSession({ data: null, error: null, isPending: true, isRefetching: true });
    emitSession({ data: { user: { id: '1' } }, error: null, isPending: false, isRefetching: true });
    await Promise.resolve();
    expect(settled).toBe(false);

    emitSession({
      data: { user: { id: '1' } },
      error: null,
      isPending: false,
      isRefetching: false,
    });
    const result = await pending;

    expect(result.error).toBeNull();
    expect(stopListening).toHaveBeenCalledTimes(1);
  });

  it('reports an unconfirmed session when the refresh fails or returns a guest', async () => {
    const failed = setup();
    const failedSignIn = failed.emailOtp.signIn(emailCode);
    await Promise.resolve();
    await Promise.resolve();
    failed.emitSession({
      data: null,
      error: { status: 500 },
      isPending: false,
      isRefetching: false,
    });
    expect((await failedSignIn).error).toMatchObject({
      statusText: 'SESSION_NOT_CONFIRMED',
      error: { code: 'network_error' },
    });

    const guest = setup();
    const guestSignIn = guest.emailOtp.signIn(emailCode);
    await Promise.resolve();
    await Promise.resolve();
    guest.emitSession({ data: null, error: null, isPending: false, isRefetching: false });
    expect((await guestSignIn).error).toMatchObject({ statusText: 'SESSION_NOT_CONFIRMED' });
  });

  it('reports an unconfirmed session when the client has no session atom', async () => {
    const fetch = jest.fn().mockResolvedValue({ data: { status: true }, error: null });
    const { emailOtp } = sellerDeskEmailOtpClient().getActions(fetch as unknown as ActionArgs[0], {
      notify: jest.fn(),
      listen: jest.fn(),
      atoms: {},
    });

    expect((await emailOtp.signIn(emailCode)).error).toMatchObject({
      statusText: 'SESSION_NOT_CONFIRMED',
    });
  });

  it('reports an unconfirmed session when the refresh never settles', async () => {
    jest.useFakeTimers();
    try {
      const { emailOtp, stopListening } = setup();
      const pending = emailOtp.signIn(emailCode);
      await jest.advanceTimersByTimeAsync(SESSION_CONFIRMATION_TIMEOUT_MS);

      expect((await pending).error).toMatchObject({ statusText: 'SESSION_NOT_CONFIRMED' });
      expect(stopListening).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('requests an email change code for the replacement address', async () => {
    const { fetch, notify, emailOtp } = setup();
    const body = { email: emailCode.email };

    await emailOtp.requestEmailChange(body);

    expect(fetch).toHaveBeenCalledWith('/email-otp/request-email-change', {
      method: 'POST',
      body,
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('refreshes the session only when the email change is confirmed', async () => {
    const { fetch, notify, emailOtp } = setup();
    fetch.mockResolvedValueOnce({ data: null, error: { code: 'INVALID_OTP' } });

    await expect(emailOtp.confirmEmailChange(emailCode)).resolves.toMatchObject({
      error: { code: 'INVALID_OTP' },
    });
    expect(notify).not.toHaveBeenCalled();

    await emailOtp.confirmEmailChange(emailCode);
    expect(fetch).toHaveBeenLastCalledWith('/email-otp/change-email', {
      method: 'POST',
      body: emailCode,
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('$sessionSignal');
  });
});
