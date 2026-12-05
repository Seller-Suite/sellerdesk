import { AUTH_ERROR_CODES } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { AUTH_NETWORK_ERROR_MESSAGE } from '../../src/constants';
import { VerifyEmailScreen } from '../../src/screens/verifyEmailScreen';
import type { AuthActionResult, VerifyEmailScreenProps } from '../../src/types';
import { failureResult, SAMPLE_CODE, SAMPLE_EMAIL, SUCCESS_RESULT } from '../utils/authFixtures';

/** Renders the email verification screen with resolving mocks; overrides replace individual handlers. */
async function renderVerifyEmailScreen(overrides: Partial<VerifyEmailScreenProps> = {}) {
  const props: VerifyEmailScreenProps = {
    email: SAMPLE_EMAIL,
    onVerify: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onResend: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onBack: jest.fn(),
    onVerified: jest.fn(),
    ...overrides,
  };
  await render(<VerifyEmailScreen {...props} />);
  return props;
}

/** Types the six-digit code into the code boxes and waits for the verify button to enable. */
async function enterCode(code: string) {
  await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), code);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify email' })).toBeEnabled());
}

describe('VerifyEmailScreen', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the heading, the address the code went to and a disabled verify button', async () => {
    await renderVerifyEmailScreen();

    expect(screen.getByRole('header', { name: 'Check your email' })).toBeOnTheScreen();
    expect(screen.getByText('We sent a 6-digit code to')).toBeOnTheScreen();
    expect(screen.getByText(SAMPLE_EMAIL)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Verify email' })).toBeDisabled();
  });

  it('verifies a complete code and reports success', async () => {
    const props = await renderVerifyEmailScreen();

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));

    await waitFor(() => expect(props.onVerified).toHaveBeenCalledTimes(1));
    expect(props.onVerify).toHaveBeenCalledWith(SAMPLE_CODE);
  });

  it('keeps the digits and shows the wrong-code frame for an incorrect code', async () => {
    const props = await renderVerifyEmailScreen({
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.INVALID_CODE)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));

    expect(await screen.findByRole('header', { name: 'That code isn’t right' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Digit 1 of 6')).toHaveProp('value', '4');
    expect(props.onVerified).not.toHaveBeenCalled();
  });

  it('shows the expired frame and waits for the resend cooldown before offering a new code', async () => {
    jest.useFakeTimers();
    const props = await renderVerifyEmailScreen({
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.CODE_EXPIRED)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));

    expect(await screen.findByRole('header', { name: 'Your code has expired' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeDisabled();

    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send a new code' }));

    await waitFor(() => expect(props.onResend).toHaveBeenCalledTimes(1));
  });

  it('locks the form after too many attempts and offers a way back to sign in', async () => {
    const props = await renderVerifyEmailScreen({
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 900)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));

    expect(await screen.findByRole('header', { name: 'Too many attempts' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again in 15:00' })).toBeDisabled();

    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign up' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(props.onBack).toHaveBeenCalledTimes(2);
  });

  it('sends the lockout sign-in link to onSignIn when the flow provides one', async () => {
    const onSignIn = jest.fn();
    const props = await renderVerifyEmailScreen({
      onSignIn,
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 900)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    await fireEvent.press(await screen.findByRole('link', { name: 'Back to sign in' }));

    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(props.onBack).not.toHaveBeenCalled();
  });

  it('returns to the code form once the lockout has ended', async () => {
    await renderVerifyEmailScreen({
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 0)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('header', { name: 'Check your email' })).toBeOnTheScreen();
  });

  it('requests a new code after the cooldown has ended', async () => {
    jest.useFakeTimers();
    const props = await renderVerifyEmailScreen();

    expect(screen.getByText('Resend code in 00:30')).toBeOnTheScreen();
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await fireEvent.press(screen.getByRole('link', { name: 'Resend code' }));

    await waitFor(() => expect(props.onResend).toHaveBeenCalledTimes(1));
  });

  it('fills the code from the clipboard when the paste link is used', async () => {
    const onPasteFromClipboard = jest.fn(async () => '482 916');
    await renderVerifyEmailScreen({ onPasteFromClipboard });

    await fireEvent.press(screen.getByRole('link', { name: 'Paste code from email' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Verify email' })).toBeEnabled());
    expect(onPasteFromClipboard).toHaveBeenCalledTimes(1);
  });

  it('offers only the back-to-sign-up link and no change-address link', async () => {
    const props = await renderVerifyEmailScreen();

    expect(screen.queryByRole('link', { name: 'Change email address' })).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign up' }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('replaces the sent line with a failure notice when the arrival send fails and offers a resend at once', async () => {
    const props = await renderVerifyEmailScreen({
      sendArrivalCode: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.NETWORK_ERROR)
      ),
    });

    expect(await screen.findByText(AUTH_NETWORK_ERROR_MESSAGE)).toBeOnTheScreen();
    expect(screen.getByText('We couldn’t send a 6-digit code to')).toBeOnTheScreen();
    expect(screen.queryByText('We sent a 6-digit code to')).toBeNull();

    await fireEvent.press(screen.getByRole('link', { name: 'Resend code' }));

    await waitFor(() => expect(props.onResend).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('We sent a 6-digit code to')).toBeOnTheScreen();
    expect(screen.getByText('Resend code in 00:30')).toBeOnTheScreen();
  });

  it('keeps the resend control disabled while the arrival send is pending', async () => {
    const props = await renderVerifyEmailScreen({
      sendArrivalCode: jest.fn(() => new Promise<AuthActionResult>(() => undefined)),
    });

    expect(screen.getByText('We sent a 6-digit code to')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'Resend code' }));

    expect(props.onResend).not.toHaveBeenCalled();
  });

  it('labels the back link and the lockout top link with the backLabel the route supplies', async () => {
    const props = await renderVerifyEmailScreen({
      backLabel: 'Back to sign in',
      onVerify: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 900)
      ),
    });

    await enterCode(SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));

    expect(await screen.findByRole('header', { name: 'Too many attempts' })).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Back to sign up' })).toBeNull();
    // Both links return through onBack when no onSignIn is supplied, so pressing each one counts toward onBack.
    const backToSignInLinks = screen.getAllByRole('link', { name: 'Back to sign in' });
    expect(backToSignInLinks).toHaveLength(2);

    for (const backLink of backToSignInLinks) {
      await fireEvent.press(backLink);
    }
    expect(props.onBack).toHaveBeenCalledTimes(2);
  });
});
