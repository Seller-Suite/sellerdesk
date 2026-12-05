import { sellerDeskEmailOtpClient } from '../../src/lib/emailOtpClient';

type ActionArgs = Parameters<ReturnType<typeof sellerDeskEmailOtpClient>['getActions']>;

const emailCode = { email: 'asha@example.com', code: '012345' };

describe('SellerDesk email OTP client', () => {
  // Creates the actions with a fake transport and tracks session notifications.
  function setup() {
    const fetch = jest.fn().mockResolvedValue({ data: { status: true }, error: null });
    const notify = jest.fn();
    const { emailOtp } = sellerDeskEmailOtpClient().getActions(fetch as unknown as ActionArgs[0], {
      notify,
      listen: jest.fn(),
      atoms: {},
    });
    return { fetch, notify, emailOtp };
  }

  it('sends code requests to the verification and recovery endpoints', async () => {
    const { fetch, emailOtp } = setup();
    const body = { email: emailCode.email };

    await emailOtp.sendVerificationOtp(body);
    await emailOtp.requestPasswordReset(body);

    expect(fetch).toHaveBeenNthCalledWith(1, '/email-otp/send-verification-otp', {
      method: 'POST',
      body,
    });
    expect(fetch).toHaveBeenNthCalledWith(2, '/email-otp/request-password-reset', {
      method: 'POST',
      body,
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

  it('uses the recovery code and forwards both password fields verbatim', async () => {
    const { fetch, notify, emailOtp } = setup();
    const reset = { ...emailCode, newPassword: 'example1', confirmPassword: 'different1' };

    await emailOtp.checkVerificationOtp(emailCode);
    await emailOtp.resetPassword(reset);

    expect(fetch).toHaveBeenNthCalledWith(1, '/email-otp/check-verification-otp', {
      method: 'POST',
      body: emailCode,
    });
    expect(fetch).toHaveBeenNthCalledWith(2, '/email-otp/reset-password', {
      method: 'POST',
      body: reset,
    });
    expect(notify).not.toHaveBeenCalled();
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
