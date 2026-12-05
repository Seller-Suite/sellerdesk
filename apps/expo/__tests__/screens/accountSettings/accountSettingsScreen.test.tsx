import { fireEvent, render, screen } from '@testing-library/react-native';

import { authClient } from '@/lib/authClient';
import { AccountSettingsScreen } from '@/screens/accountSettings/accountSettingsScreen';

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({ data: { user: { email: 'current@example.com', emailVerified: false } } }),
    emailOtp: {
      sendVerificationOtp: jest.fn(),
      verifyEmail: jest.fn(),
      requestEmailChange: jest.fn(),
      confirmEmailChange: jest.fn(),
    },
  },
}));

describe('Account Settings email verification', () => {
  it('sends a code to the current email and marks it verified after confirmation', async () => {
    jest.mocked(authClient.emailOtp.sendVerificationOtp).mockResolvedValue({
      data: { success: true },
      error: null,
    });
    jest.mocked(authClient.emailOtp.verifyEmail).mockResolvedValue({
      data: { status: true },
      error: null,
    });

    await render(<AccountSettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));
    expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({
      email: 'current@example.com',
    });

    await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText('current@example.com · Verified')).toBeOnTheScreen();
  });

  it('verifies the replacement address through the session-bound endpoints', async () => {
    jest.mocked(authClient.emailOtp.requestEmailChange).mockResolvedValue({
      data: { success: true },
      error: null,
    });
    jest.mocked(authClient.emailOtp.confirmEmailChange).mockResolvedValue({
      data: { success: true },
      error: null,
    });

    await render(<AccountSettingsScreen />);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'new@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));
    expect(authClient.emailOtp.requestEmailChange).toHaveBeenCalledWith({
      email: 'new@example.com',
    });

    await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    expect(authClient.emailOtp.confirmEmailChange).toHaveBeenCalledWith({
      email: 'new@example.com',
      code: '123456',
    });
    expect(await screen.findByText('new@example.com · Verified')).toBeOnTheScreen();
  });

  it('shows the server message from the error envelope when a code send is refused', async () => {
    // The client resolves with the API envelope beside the HTTP status, as better-fetch merges it.
    const refusal = {
      data: null,
      error: {
        error: {
          code: 'resend_too_soon',
          message: 'Please wait before requesting another code.',
          retryAfterSeconds: 30,
        },
        status: 429,
        statusText: 'Too Many Requests',
      },
    };
    jest.mocked(authClient.emailOtp.sendVerificationOtp).mockResolvedValueOnce(refusal);

    await render(<AccountSettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    expect(
      await screen.findByText('Please wait before requesting another code.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send verification code' })).toBeOnTheScreen();
  });
});
