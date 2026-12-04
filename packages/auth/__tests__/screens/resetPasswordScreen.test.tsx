import { AUTH_ERROR_CODES, PASSWORD_MISMATCH_MESSAGE } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { RESET_CODE_INVALID_MESSAGE } from '../../src/constants';
import { ResetPasswordScreen } from '../../src/screens/resetPasswordScreen';
import type { AuthActionResult, ResetPasswordScreenProps } from '../../src/types';
import {
  failureResult,
  SAMPLE_CODE,
  SAMPLE_EMAIL,
  SAMPLE_PASSWORD,
  SUCCESS_RESULT,
} from '../utils/authFixtures';

/** Renders the reset-password screen with resolving mocks; overrides replace individual handlers. */
async function renderResetPasswordScreen(overrides: Partial<ResetPasswordScreenProps> = {}) {
  const props: ResetPasswordScreenProps = {
    email: SAMPLE_EMAIL,
    code: SAMPLE_CODE,
    onReset: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onBack: jest.fn(),
    onPasswordUpdated: jest.fn(),
    ...overrides,
  };
  await render(<ResetPasswordScreen {...props} />);
  return props;
}

/** Types the new password and its confirmation. */
async function enterPasswords(newPassword: string, confirmPassword: string) {
  await fireEvent.changeText(screen.getByLabelText('New password'), newPassword);
  await fireEvent.changeText(screen.getByLabelText('Confirm new password'), confirmPassword);
}

describe('ResetPasswordScreen', () => {
  it('renders the heading, both password fields and the session note', async () => {
    await renderResetPasswordScreen();

    expect(screen.getByRole('header', { name: 'Set a new password' })).toBeOnTheScreen();
    expect(screen.getByLabelText('New password')).toBeOnTheScreen();
    expect(screen.getByLabelText('Confirm new password')).toBeOnTheScreen();
    expect(
      screen.getByText('Resetting your password will sign out your other sessions.')
    ).toBeOnTheScreen();
  });

  it('gives each password label a Show control and outlines the reset button with the control border', async () => {
    await renderResetPasswordScreen();

    expect(screen.getAllByRole('button', { name: 'Show password' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Reset password' }).props.className).toContain(
      'bg-primary border-control-border'
    );
  });

  it('rejects a confirmation that does not match before submitting', async () => {
    const props = await renderResetPasswordScreen();

    await enterPasswords(SAMPLE_PASSWORD, 'Passw0rd2');
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));

    expect(await screen.findByText(PASSWORD_MISMATCH_MESSAGE)).toBeOnTheScreen();
    expect(props.onReset).not.toHaveBeenCalled();
  });

  it('rejects a password that breaks the policy before submitting', async () => {
    const props = await renderResetPasswordScreen();

    await enterPasswords('short', 'short');
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));

    expect(
      await screen.findByText('Use at least 8 characters, including a letter and number.')
    ).toBeOnTheScreen();
    expect(props.onReset).not.toHaveBeenCalled();
  });

  it('sets the password and reports success', async () => {
    const props = await renderResetPasswordScreen();

    await enterPasswords(SAMPLE_PASSWORD, SAMPLE_PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));

    await waitFor(() => expect(props.onPasswordUpdated).toHaveBeenCalledTimes(1));
    expect(props.onReset).toHaveBeenCalledWith({
      newPassword: SAMPLE_PASSWORD,
      confirmPassword: SAMPLE_PASSWORD,
    });
  });

  it.each([AUTH_ERROR_CODES.INVALID_CODE, AUTH_ERROR_CODES.CODE_EXPIRED])(
    'asks for a new code when the server answers %s',
    async (code) => {
      const props = await renderResetPasswordScreen({
        onReset: jest.fn(async (): Promise<AuthActionResult> => failureResult(code)),
      });

      await enterPasswords(SAMPLE_PASSWORD, SAMPLE_PASSWORD);
      await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));

      expect(await screen.findByText(RESET_CODE_INVALID_MESSAGE)).toBeOnTheScreen();
      expect(props.onPasswordUpdated).not.toHaveBeenCalled();
    }
  );

  it('shows the generic message for other failures', async () => {
    await renderResetPasswordScreen({
      onReset: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.UNKNOWN)
      ),
    });

    await enterPasswords(SAMPLE_PASSWORD, SAMPLE_PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeOnTheScreen();
  });

  it('returns to verification from the back link', async () => {
    const props = await renderResetPasswordScreen();

    await fireEvent.press(screen.getByRole('link', { name: 'Back to verification' }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});
