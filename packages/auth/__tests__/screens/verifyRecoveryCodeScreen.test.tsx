import { AUTH_ERROR_CODES } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { VerifyRecoveryCodeScreen } from '../../src/screens/verifyRecoveryCodeScreen';
import type { AuthActionResult, VerifyRecoveryCodeScreenProps } from '../../src/types';
import { failureResult, SAMPLE_CODE, SAMPLE_EMAIL, SUCCESS_RESULT } from '../utils/authFixtures';

/** Renders the recovery-code screen with resolving mocks; overrides replace individual handlers. */
async function renderVerifyRecoveryCodeScreen(
  overrides: Partial<VerifyRecoveryCodeScreenProps> = {}
) {
  const props: VerifyRecoveryCodeScreenProps = {
    email: SAMPLE_EMAIL,
    onVerifyCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onResend: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onBack: jest.fn(),
    onVerified: jest.fn(),
    ...overrides,
  };
  await render(<VerifyRecoveryCodeScreen {...props} />);
  return props;
}

/** Types the six-digit code into the code boxes and waits for the verify button to enable. */
async function enterCode(code: string) {
  await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), code);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Verify recovery code' })).toBeEnabled()
  );
}

describe('VerifyRecoveryCodeScreen', () => {
  it('describes the recovery code without confirming the account exists', async () => {
    await renderVerifyRecoveryCodeScreen();

    expect(
      screen.getByText(
        `If an account exists for ${SAMPLE_EMAIL}, we’ve sent a 6-digit recovery code.`
      )
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Verify recovery code' })).toBeDisabled();
  });

  it('verifies the recovery code and passes it on', async () => {
    const props = await renderVerifyRecoveryCodeScreen();

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify recovery code' }));

    await waitFor(() => expect(props.onVerified).toHaveBeenCalledWith(SAMPLE_CODE));
    expect(props.onVerifyCode).toHaveBeenCalledWith(SAMPLE_CODE);
  });

  it('shows the wrong-code frame when the recovery code is incorrect', async () => {
    const props = await renderVerifyRecoveryCodeScreen({
      onVerifyCode: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.INVALID_CODE)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify recovery code' }));

    expect(await screen.findByRole('header', { name: 'That code isn’t right' })).toBeOnTheScreen();
    expect(props.onVerified).not.toHaveBeenCalled();
  });

  it('shows the lockout frame after too many attempts', async () => {
    await renderVerifyRecoveryCodeScreen({
      onVerifyCode: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 60)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify recovery code' }));

    expect(await screen.findByRole('header', { name: 'Too many attempts' })).toBeOnTheScreen();
    expect(
      screen.getByText('Try again in 1 minute. Requesting another code won’t reset this limit.')
    ).toBeOnTheScreen();
  });

  it('sends the lockout sign-in link to onSignIn and the forgot-password top link to onBack', async () => {
    const onSignIn = jest.fn();
    const props = await renderVerifyRecoveryCodeScreen({
      onSignIn,
      onVerifyCode: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 60)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify recovery code' }));
    await fireEvent.press(await screen.findByRole('link', { name: 'Back to sign in' }));

    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(props.onBack).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('link', { name: 'Back to forgot password' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('offers only the back link and no use-a-different-email link', async () => {
    const props = await renderVerifyRecoveryCodeScreen();

    expect(screen.queryByRole('link', { name: 'Use a different email' })).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'Back to forgot password' }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('uses the clipboard reader only when one is supplied', async () => {
    const onPasteFromClipboard = jest.fn(async () => SAMPLE_CODE);
    await renderVerifyRecoveryCodeScreen({ onPasteFromClipboard });

    await fireEvent.press(screen.getByRole('link', { name: 'Paste code from email' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify recovery code' })).toBeEnabled()
    );
  });
});
