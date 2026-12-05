import { AUTH_ERROR_CODES, type AuthErrorCode } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { COMING_SOON_HINT } from '../../src/constants';
import { SignUpScreen } from '../../src/screens/signUpScreen';
import type { AuthActionResult, SignUpScreenProps } from '../../src/types';
import {
  failureResult,
  SAMPLE_EMAIL,
  SAMPLE_PASSWORD,
  SUCCESS_RESULT,
} from '../utils/authFixtures';

/** Failures that are not special-cased on sign-up and show their own banner text. */
const GENERIC_FAILURES: readonly [AuthErrorCode, string][] = [
  [AUTH_ERROR_CODES.UNKNOWN, 'Something went wrong. Please try again.'],
  [AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE, 'Account email is unavailable right now.'],
];

/** Renders the sign-up screen with resolving mocks for every action; overrides replace individual handlers. */
async function renderSignUpScreen(overrides: Partial<SignUpScreenProps> = {}) {
  const props: SignUpScreenProps = {
    providers: ['google', 'facebook'],
    onSignUp: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSignIn: jest.fn(),
    onForgotPassword: jest.fn(),
    onSocialSignIn: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onVerificationRequired: jest.fn(),
    ...overrides,
  };
  await render(<SignUpScreen {...props} />);
  return props;
}

/** Types a valid email and password into the sign-up fields. */
async function fillValidSignUpForm() {
  await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
  await fireEvent.changeText(screen.getByLabelText('Password'), SAMPLE_PASSWORD);
}

describe('SignUpScreen', () => {
  it('renders no insight card under the form in the default frame', async () => {
    await renderSignUpScreen();

    expect(screen.queryByTestId(/insight/)).toBeNull();
    expect(screen.getByTestId('sign-up-form-column')).toBeOnTheScreen();
  });

  it('renders the heading, the providers, the fields and the terms links', async () => {
    await renderSignUpScreen();

    expect(
      screen.getByRole('header', { name: 'Create your SellerDesk account' })
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeOnTheScreen();
    expect(screen.getByText('or continue with email')).toBeOnTheScreen();
    expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    expect(screen.getByLabelText('Password')).toBeOnTheScreen();
    expect(
      screen.getByText('At least 8 characters, including a letter and number.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: 'Terms of Service' })).toHaveProp(
      'accessibilityHint',
      COMING_SOON_HINT
    );
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveProp(
      'accessibilityHint',
      COMING_SOON_HINT
    );
  });

  it('keeps create-account enabled and flags invalid fields on submit without calling sign-up', async () => {
    const props = await renderSignUpScreen();

    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'not-an-email');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(props.onSignUp).not.toHaveBeenCalled();
  });

  it('creates the account with the normalised email and moves on to verification', async () => {
    const props = await renderSignUpScreen();

    await fireEvent.changeText(
      screen.getByLabelText('Email address'),
      `  ${SAMPLE_EMAIL.toUpperCase()} `
    );
    await fireEvent.changeText(screen.getByLabelText('Password'), SAMPLE_PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(props.onVerificationRequired).toHaveBeenCalledWith(SAMPLE_EMAIL));
    expect(props.onSignUp).toHaveBeenCalledWith({ email: SAMPLE_EMAIL, password: SAMPLE_PASSWORD });
  });

  it('flags an invalid email on blur and keeps create-account enabled', async () => {
    await renderSignUpScreen();

    await fireEvent.changeText(screen.getByLabelText('Email address'), 'not-an-email');
    await fireEvent(screen.getByLabelText('Email address'), 'blur');

    expect(await screen.findByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  });

  it('flags a weak password on blur', async () => {
    await renderSignUpScreen();

    await fireEvent.changeText(screen.getByLabelText('Password'), 'short');
    await fireEvent(screen.getByLabelText('Password'), 'blur');

    expect(
      await screen.findByText('Use at least 8 characters, including a letter and number.')
    ).toBeOnTheScreen();
  });

  it('marks the email as already registered and offers sign-in and password reset', async () => {
    const props = await renderSignUpScreen({
      onSignUp: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED)
      ),
    });

    await fillValidSignUpForm();
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByText(
        'An account with this email already exists. Sign in or reset your password.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Sign in instead' }));
    await fireEvent.press(screen.getByRole('link', { name: 'Forgot your password? Reset it' }));
    expect(props.onSignIn).toHaveBeenCalledTimes(1);
    expect(props.onForgotPassword).toHaveBeenCalledTimes(1);
  });

  it('keeps the entries and offers a retry when the connection drops', async () => {
    const onSignUp = jest
      .fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT)
      .mockResolvedValueOnce(failureResult(AUTH_ERROR_CODES.NETWORK_ERROR));
    const props = await renderSignUpScreen({ onSignUp });

    await fillValidSignUpForm();
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('header', { name: 'Let’s try that again' })).toBeOnTheScreen();
    expect(
      screen.getByText('Unable to connect. Check your internet connection and try again.')
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Email address')).toHaveProp('value', SAMPLE_EMAIL);

    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(props.onVerificationRequired).toHaveBeenCalledWith(SAMPLE_EMAIL));
    expect(onSignUp).toHaveBeenCalledTimes(2);
  });

  it.each(GENERIC_FAILURES)('shows the mapped banner for %s', async (code, message) => {
    await renderSignUpScreen({
      onSignUp: jest.fn(async (): Promise<AuthActionResult> => failureResult(code)),
    });

    await fillValidSignUpForm();
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText(message)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  });

  it('starts a social sign-up with the chosen provider', async () => {
    const props = await renderSignUpScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Facebook' }));

    await waitFor(() => expect(props.onSocialSignIn).toHaveBeenCalledWith('facebook'));
  });

  it('replaces an earlier form failure with the provider message when a provider is tapped', async () => {
    await renderSignUpScreen({
      providers: ['facebook'],
      onSignUp: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.UNKNOWN)
      ),
    });

    await fillValidSignUpForm();
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByText('Something went wrong. Please try again.');

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(
      await screen.findByText('Google sign-in isn’t available yet. Use your email instead.')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Something went wrong. Please try again.')).toBeNull();
  });

  it('blocks account creation while a social sign-up is pending and re-enables it afterwards', async () => {
    let settleSocialSignUp: (result: AuthActionResult) => void = () => undefined;
    const props = await renderSignUpScreen({
      onSocialSignIn: jest.fn(
        () =>
          new Promise<AuthActionResult>((resolve) => {
            settleSocialSignUp = resolve;
          })
      ),
    });

    await fillValidSignUpForm();
    // The social press is not awaited: its promise stays pending until the test settles it below.
    void fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));
    fireEvent(screen.getByLabelText('Password'), 'submitEditing');
    expect(props.onSignUp).not.toHaveBeenCalled();

    await act(async () => {
      settleSocialSignUp(SUCCESS_RESULT);
    });
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  });

  it('routes the sign-in link in the footer to its handler', async () => {
    const props = await renderSignUpScreen();

    await fireEvent.press(screen.getByRole('link', { name: 'Already have an account? Sign in' }));

    expect(props.onSignIn).toHaveBeenCalledTimes(1);
  });
});
