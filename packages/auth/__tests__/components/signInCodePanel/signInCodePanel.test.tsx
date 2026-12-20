import { AUTH_ERROR_CODES } from '@repo/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { SignInCodePanel } from '../../../src/components/signInCodePanel/signInCodePanel';
import type { SignInCodePanelProps } from '../../../src/types';
import { failureResult, SAMPLE_CODE, SAMPLE_EMAIL, SUCCESS_RESULT } from '../../utils/authFixtures';

/** Builds panel props with succeeding actions; each test overrides only the action it exercises. */
function buildProps(overrides: Partial<SignInCodePanelProps> = {}): SignInCodePanelProps {
  return {
    email: SAMPLE_EMAIL,
    onChangeEmail: jest.fn(),
    onResend: jest.fn().mockResolvedValue(SUCCESS_RESULT),
    onSignedIn: jest.fn(),
    onVerify: jest.fn().mockResolvedValue(SUCCESS_RESULT),
    ...overrides,
  };
}

/** Types a full code and presses the verify button. */
async function submitSampleCode() {
  await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), SAMPLE_CODE);
  await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }));
}

describe('SignInCodePanel', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('signs in when the verified code is accepted', async () => {
    const props = buildProps();
    await render(<SignInCodePanel {...props} />);

    await submitSampleCode();

    expect(props.onVerify).toHaveBeenCalledWith(SAMPLE_CODE);
    expect(props.onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('shows the incorrect-code message and keeps submit available', async () => {
    const props = buildProps({
      onVerify: jest.fn().mockResolvedValue(failureResult(AUTH_ERROR_CODES.INVALID_CODE)),
    });
    await render(<SignInCodePanel {...props} />);

    await submitSampleCode();

    expect(
      await screen.findByText('Check the 6 digits and try again. Use the latest code we sent.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Verify and sign in' })).toBeEnabled();
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it('shows the expired message and disables submit until a new code is requested', async () => {
    const props = buildProps({
      onVerify: jest.fn().mockResolvedValue(failureResult(AUTH_ERROR_CODES.CODE_EXPIRED)),
    });
    await render(<SignInCodePanel {...props} />);

    await submitSampleCode();

    expect(await screen.findByText('Your code has expired. Request a new one.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Verify and sign in' })).toBeDisabled();
  });

  it('shows the server message for errors that are neither wrong nor expired codes', async () => {
    const props = buildProps({
      onVerify: jest.fn().mockResolvedValue(failureResult(AUTH_ERROR_CODES.NETWORK_ERROR)),
    });
    await render(<SignInCodePanel {...props} />);

    await submitSampleCode();

    expect(
      await screen.findByText('Unable to connect. Check your internet connection and try again.')
    ).toBeOnTheScreen();
  });

  it('replaces the form with the lockout view after too many wrong codes', async () => {
    const props = buildProps({
      onVerify: jest.fn().mockResolvedValue(failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, 900)),
    });
    await render(<SignInCodePanel {...props} />);

    await submitSampleCode();

    expect(await screen.findByRole('button', { name: 'Try again in 15:00' })).toBeDisabled();
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();

    await fireEvent.press(screen.getByText('Change email'));
    expect(props.onChangeEmail).toHaveBeenCalledTimes(1);
  });

  it('starts the resend cooldown after a new code is sent', async () => {
    const props = buildProps();
    await render(<SignInCodePanel {...props} />);

    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await fireEvent.press(screen.getByText('Resend code'));

    expect(props.onResend).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Resend code (00:30)')).toBeOnTheScreen();

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Resend code (00:29)')).toBeOnTheScreen();
  });

  it('lets the person go back to change the email', async () => {
    const props = buildProps();
    await render(<SignInCodePanel {...props} />);

    await fireEvent.press(screen.getByText('Change email'));

    expect(props.onChangeEmail).toHaveBeenCalledTimes(1);
  });
});
