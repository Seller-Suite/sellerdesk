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
});
