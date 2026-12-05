import { AUTH_ERROR_CODES } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ForgotPasswordScreen } from '../../src/screens/forgotPasswordScreen';
import type { AuthActionResult, ForgotPasswordScreenProps } from '../../src/types';
import { failureResult, SAMPLE_EMAIL, SUCCESS_RESULT } from '../utils/authFixtures';

/** Renders the forgot-password screen with resolving mocks; overrides replace individual handlers. */
async function renderForgotPasswordScreen(overrides: Partial<ForgotPasswordScreenProps> = {}) {
  const props: ForgotPasswordScreenProps = {
    onRequestCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onBack: jest.fn(),
    onCodeSent: jest.fn(),
    ...overrides,
  };
  await render(<ForgotPasswordScreen {...props} />);
  return props;
}

describe('ForgotPasswordScreen', () => {
  it('renders the heading, the explanation, the email field and the footnote', async () => {
    await renderForgotPasswordScreen();

    expect(screen.getByRole('header', { name: 'Forgot your password?' })).toBeOnTheScreen();
    expect(
      screen.getByText('Enter your email and we’ll send a 6-digit recovery code.')
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'If an account exists, we’ll email a code. Your account details stay private.'
      )
    ).toBeOnTheScreen();
    expect(
      screen.getByText(
        'If an account exists, we’ll email a code. Your account details stay private.'
      )
    ).toHaveProp('className', expect.stringContaining('text-body-compact'));
  });

  it('starts with the email the caller provides', async () => {
    await renderForgotPasswordScreen({ initialEmail: SAMPLE_EMAIL });

    expect(screen.getByLabelText('Email address')).toHaveProp('value', SAMPLE_EMAIL);
  });

  it('shows the email validation message and does not request a code for an invalid address', async () => {
    const props = await renderForgotPasswordScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Send recovery code' }));

    expect(await screen.findByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(props.onRequestCode).not.toHaveBeenCalled();
  });

  it('requests a code for the normalised email and reports the address once accepted', async () => {
    const props = await renderForgotPasswordScreen();

    await fireEvent.changeText(
      screen.getByLabelText('Email address'),
      `  ${SAMPLE_EMAIL.toUpperCase()} `
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Send recovery code' }));

    await waitFor(() => expect(props.onCodeSent).toHaveBeenCalledWith(SAMPLE_EMAIL));
    expect(props.onRequestCode).toHaveBeenCalledWith(SAMPLE_EMAIL);
  });

  it('shows the request failure in the banner and stays on the form', async () => {
    const props = await renderForgotPasswordScreen({
      onRequestCode: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE)
      ),
    });

    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    await fireEvent.press(screen.getByRole('button', { name: 'Send recovery code' }));

    expect(await screen.findByText('Account email is unavailable right now.')).toBeOnTheScreen();
    expect(props.onCodeSent).not.toHaveBeenCalled();
  });

  it('returns to sign in from the back link', async () => {
    const props = await renderForgotPasswordScreen();

    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign in' }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});
